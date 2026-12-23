# One helper per recording. A closed input pipe ends the helper even if Node exits abruptly.
param([int]$AppPid)
$ErrorActionPreference = 'Stop'
$hostProcess = Get-Process -Id $AppPid
if ($hostProcess.ProcessName -ne 'plvs' -or [IntPtr]::Size -ne 8) { throw 'Expected PLVS on x64 Windows' }
$started = $hostProcess.StartTime
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class DesktopObservation {
    [DllImport("wtsapi32.dll", EntryPoint="WTSQuerySessionInformationW")]
    static extern bool Query(IntPtr server, int session, int field, out IntPtr buffer, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    public static int SessionField(int session, int field) {
        IntPtr buffer;
        int bytes;
        if (!Query(IntPtr.Zero, session, field, out buffer, out bytes)) return -1;
        try { return bytes >= 2 ? Marshal.ReadInt16(buffer) : -1; }
        finally { WTSFreeMemory(buffer); }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Region {
        public long Base, Allocation;
        public uint Protection, Padding;
        public long Size;
        public uint State, Access, Type;
    }
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    // PROCESS_MEMORY_COUNTERS_EX2 on x64. PrivateUsage is commit, not resident RAM.
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryCounters {
        public uint Size, PageFaultCount;
        public ulong PeakWorkingSetSize, WorkingSetSize, QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage;
        public ulong QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage, PagefileUsage, PeakPagefileUsage;
        public ulong PrivateUsage, PrivateWorkingSetSize, SharedCommitUsage;
    }
    [DllImport("kernel32.dll")]
    static extern bool K32GetProcessMemoryInfo(IntPtr process, ref MemoryCounters counters, uint size);
    public static long PrivateWorkingSet(int pid) {
        IntPtr handle = OpenProcess(0x1000, false, pid);
        if (handle == IntPtr.Zero) return -1;
        try {
            var counters = new MemoryCounters();
            counters.Size = (uint)Marshal.SizeOf(typeof(MemoryCounters));
            counters.PrivateWorkingSetSize = ulong.MaxValue;
            return K32GetProcessMemoryInfo(handle, ref counters, counters.Size)
                ? unchecked((long)counters.PrivateWorkingSetSize) : -1;
        } finally { CloseHandle(handle); }
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll")]
    static extern bool DeviceIoControl(IntPtr handle, uint code, IntPtr input, int inputSize,
        [Out] byte[] output, int outputSize, out int returned, IntPtr overlapped);

    // IOCTL_DISK_PERFORMANCE returns DISK_PERFORMANCE, beginning with two LARGE_INTEGERs
    // (BytesRead, BytesWritten). This counter includes all applications on the volume.
    public static long VolumeWrites(string drive) {
        if (drive.Length != 2 || drive[1] != ':') return -1;
        IntPtr h = CreateFile(@"\\.\" + drive, 0, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (h == new IntPtr(-1)) return -1;
        try {
            byte[] data = new byte[256];
            int count;
            if (!DeviceIoControl(h, 0x70020, IntPtr.Zero, 0, data, data.Length, out count,
                IntPtr.Zero) || count < 16) return -1;
            return BitConverter.ToInt64(data, 8);
        } finally { CloseHandle(h); }
    }
    [DllImport("kernel32.dll")] static extern UIntPtr VirtualQueryEx(
        IntPtr process, IntPtr address, out Region region, UIntPtr length);

    // Empirical layout on WebView2 159. A matching reservation is only a candidate.
    // Query address ranges only. Reading payloads would bring cold pages back into RAM.
    public static long CandidateBytes(int pid) {
        IntPtr handle = OpenProcess(0x400, false, pid);
        if (handle == IntPtr.Zero) return -1;
        try {
            long largest = -1, start = -1, committed = 0, cursor = 0;
            bool matches = false;
            Region r;
            UIntPtr length = (UIntPtr)Marshal.SizeOf(typeof(Region));
            while (VirtualQueryEx(handle, new IntPtr(cursor), out r, length) != UIntPtr.Zero) {
                if (r.Allocation != start) {
                    if (matches && cursor - start == (32L << 30)) largest = Math.Max(largest, committed);
                    start = r.Allocation;
                    committed = 0;
                    matches = false;
                }
                if (r.State == 0x1000 && r.Type == 0x20000) {
                    // Windows can place the cage in either half of the reservation.
                    if (committed == 0) {
                        long offset = r.Base - start;
                        matches = offset == (32L << 20) || offset == (16L << 30) + (32L << 20);
                    }
                    committed += r.Size;
                }
                if (r.Size <= 0 || r.Base + r.Size <= cursor) break;
                cursor = r.Base + r.Size;
            }
            return largest;
        } finally { CloseHandle(handle); }
    }
}
'@

$drive = [IO.Path]::GetPathRoot($env:LOCALAPPDATA).TrimEnd('\')
while ($null -ne [Console]::ReadLine()) {
    try {
        $root = Get-Process -Id $AppPid -ErrorAction SilentlyContinue
        if (!$root -or $root.StartTime -ne $started) {
            [Console]::WriteLine('{"ended":true}')
            break
        }
        $rows = Get-CimInstance Win32_Process -Filter "Name='plvs.exe' OR Name='msedgewebview2.exe'" -OperationTimeoutSec 5
        $ids = New-Object 'System.Collections.Generic.HashSet[int]'
        $null = $ids.Add($AppPid)
        do {
            $changed = $false
            foreach ($p in $rows) {
                if ($p.Name -eq 'msedgewebview2.exe' -and $ids.Contains($p.ParentProcessId) -and $ids.Add($p.ProcessId)) {
                    $changed = $true
                }
            }
        } while ($changed)
        $samples = foreach ($p in $rows) {
            if (!$ids.Contains($p.ProcessId)) { continue }
            $type = [regex]::Match([string]$p.CommandLine, '--type=[a-z-]+').Value
            $candidate = if ($type -eq '--type=renderer') { [DesktopObservation]::CandidateBytes($p.ProcessId) }
            $p | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount,
                @{Name='PrivateWorkingSetSize'; Expression={[DesktopObservation]::PrivateWorkingSet($_.ProcessId)}},
                KernelModeTime, UserModeTime, @{Name='CommandLine'; Expression={$type}},
                @{Name='Candidate'; Expression={$candidate}}
        }
        $data = @{
            rows = @($samples)
            hostWriteBytes = ($rows | Where-Object ProcessId -eq $AppPid).WriteTransferCount
            volumeWriteBytes = [DesktopObservation]::VolumeWrites($drive)
            state = [DesktopObservation]::SessionField($root.SessionId, 8)
            protocol = [DesktopObservation]::SessionField($root.SessionId, 16)
        }
        [Console]::WriteLine(($data | ConvertTo-Json -Compress -Depth 4))
    } catch { [Console]::WriteLine('{"failed":true}') }
}
