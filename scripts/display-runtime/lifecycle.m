// One long-lived Desktop reader and a second VM only during external demand.
// The two heaps generate deterministic reader-local fixtures. No window or I/O.
#import "context.h"
#import <mach/mach.h>
#include <stdatomic.h>

static task_vm_info_data_t memory(void) {
  task_vm_info_data_t info = {0};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  require(task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) == KERN_SUCCESS,
          @"Cannot read own physical footprint");
  return info;
}

static void waitUntil(double target) {
  double ms = target - now();
  if (ms > 0) [NSThread sleepForTimeInterval:ms / 1000];
}

static NSString *closeReaders(JSContext *ctx) {
  [ctx[@"retire"] callWithArguments:@[]];
  JSValue *summary = [ctx[@"finish"] callWithArguments:@[]];
  require([summary isString], @"Missing retirement result");
  return summary.toString;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    require(argc == 4, @"lifecycle bundle order cycles");
    int cycles = atoi(argv[3]);
    require(cycles == 24 || cycles == 192, @"Unsupported cycle count");
    int last = 7 + cycles;
    BOOL baseline = !strcmp(argv[2], "idle");
    NSString *script = [NSString stringWithContentsOfFile:@(argv[1])
                                                encoding:NSUTF8StringEncoding error:nil];
    require(script != nil, @"Missing bundle");
    dispatch_queue_t desktop = dispatch_queue_create("probe.desktop", DISPATCH_QUEUE_SERIAL);
    dispatch_queue_t external = dispatch_queue_create("probe.external", DISPATCH_QUEUE_SERIAL);
    dispatch_group_t replies = dispatch_group_create();
    __block atomic_bool stop = false;
    __block atomic_uint ticks = 0;
    __block NSString *local;
    dispatch_async(desktop, ^{
      @autoreleasepool {
        JSContext *ctx = startContext(script, 1, @"desktop", desktop, desktop);
        double origin = now();
        for (unsigned i = 1; !atomic_load(&stop); i++) {
          @autoreleasepool {
            waitUntil(origin + 20 * i);
            [ctx[@"input"] callWithArguments:@[@(i), @(now())]];
            atomic_store(&ticks, i);
          }
        }
        local = closeReaders(ctx);
      }
    });
    double limit = now() + 3000;
    while (atomic_load(&ticks) < 50) {
      require(now() < limit, @"Desktop did not start");
      [NSThread sleepForTimeInterval:0.01];
    }

    BOOL reverse = atoi(argv[2]) != 0;
    const int order[] = {0, 1, 3, 0, 3, 1, 0};
    __block int dropped = 0, overlap = 0;
    __block JSContext *active;
    __block BOOL running = NO;
    for (int phase = 0; phase <= last; phase++) {
      @autoreleasepool {
        BOOL churn = phase >= 7 && phase < last;
        int readers = baseline ? 0 : churn ? 3 : (phase < 7 ? order[phase] : 0);
        NSString *mode = !readers ? @"off" : churn ? @"churn" :
          ((phase < 3) != reverse ? @"encode" : @"steady");
        int frames = churn ? 5 : (phase == last && cycles == 192 ? 750 : 100);
        task_vm_info_data_t before = memory();
        double boot = now(), initCpu = cpu();
        __weak JSContext *previous;
        __weak JSVirtualMachine *previousVM;
        if (readers) {
          dispatch_sync(external, ^{
            @autoreleasepool {
              active = startContext(script, readers, mode, external, external);
              running = YES;
              // Model an IPC completion that arrives after the originating VM
              // was retired. Bind to that VM even when a replacement is live.
              __weak JSContext *origin = active;
              active[@"replyLater"] = ^{
                dispatch_group_enter(replies);
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 350 * NSEC_PER_MSEC), external, ^{
                  @autoreleasepool {
                    if (origin) [origin[@"complete"] callWithArguments:@[]];
                    else {
                      dropped++;
                      if (running) overlap++;
                    }
                    dispatch_group_leave(replies);
                  }
                });
              };
            }
          });
          previous = active;
          @autoreleasepool {
            previousVM = active.virtualMachine;
          }
        }
        double start = now(), cost = cpu();
        unsigned base = atomic_load(&ticks);
        for (int i = 1; readers && i <= frames; i++) {
          waitUntil(start + 20 * i);
          double sent = now();
          dispatch_async(external, ^{
            @autoreleasepool {
              [active[@"input"] callWithArguments:@[@(i), @(sent)]];
            }
          });
        }
        if (!readers) waitUntil(start + frames * 20);
        __block NSString *summary = @"[]";
        __block double firstMs = 0;
        if (readers) {
          // Wait for the fast viewer to consume the last reading. A delayed
          // third send must still be in flight in every churn cycle.
          double deadline = now() + 500;
          __block BOOL done = NO;
          do {
            dispatch_sync(external, ^{
              @autoreleasepool {
                done = [active[@"caughtUp"] callWithArguments:@[@(frames)]].toBool;
              }
            });
            require(now() < deadline, @"Viewer failed to drain");
            if (!done) [NSThread sleepForTimeInterval:0.001];
          } while (!done);
        }
        double elapsed = now() - start, busy = cpu() - cost;
        task_vm_info_data_t loaded = memory();
        unsigned n = atomic_load(&ticks) - base;
        if (readers) {
          dispatch_sync(external, ^{
            @autoreleasepool {
              firstMs = [active[@"firstPublished"] toDouble] - boot;
              summary = closeReaders(active);
              active = nil;
              running = NO;
            }
          });
          dispatch_sync(external, ^{});
          require(previous == nil, @"Retired JSContext is still retained");
          require(previousVM == nil, @"Retired VM wrapper is still retained");
        }
        task_vm_info_data_t after = memory();
        const double mib = 1048576.;
        printf("{\"mode\":\"%s\",\"phase\":%d,\"readers\":%d,\"desktopTicks\":%u,\"bootMs\":%.2f,"
               "\"bootCpuMs\":%.2f,\"firstMs\":%.2f,\"wallMs\":%.2f,\"cpuMs\":%.2f,"
               "\"beforeMiB\":%.2f,\"loadedMiB\":%.2f,\"afterMiB\":%.2f,"
               "\"rssMiB\":[%.2f,%.2f,%.2f],\"peers\":%s}\n",
               mode.UTF8String, phase, readers, n, start - boot, cost - initCpu, firstMs, elapsed, busy,
               before.phys_footprint / mib, loaded.phys_footprint / mib, after.phys_footprint / mib,
               before.resident_size / mib, loaded.resident_size / mib, after.resident_size / mib,
               summary.UTF8String);
        fflush(stdout);
      }
    }
    require(!dispatch_group_wait(replies, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)),
            @"Pending completion");
    atomic_store(&stop, true);
    dispatch_sync(desktop, ^{});
    printf("{\"ticks\":%u,\"dropped\":%d,\"overlap\":%d,\"desktop\":%s}\n",
           atomic_load(&ticks), dropped, overlap, local.UTF8String);
  }
  return 0;
}
