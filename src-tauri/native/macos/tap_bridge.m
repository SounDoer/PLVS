// Core Audio process tap + private aggregate + IOProc (macOS 14.2+).
// PCM is forwarded by a caller-provided realtime callback.
//
// Requires Xcode / macOS SDK with Core Audio tap APIs (CATapDescription, AudioHardwareCreateProcessTap).

#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/AudioHardware.h>
#if !__has_include(<CoreAudio/CATapDescription.h>)
#error "CoreAudio/CATapDescription.h not found — install Xcode 15+ (or CLT) with macOS 14.2+ SDK."
#endif
#import <CoreAudio/CATapDescription.h>
#import <AudioToolbox/AudioToolbox.h>

#import <pthread/qos.h>
#import <stdint.h>
#import <libproc.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>

typedef void (*PLVSTapPcmCallback)(void *userdata, const float *samples, uint32_t frames,
                                    uint32_t channels, uint64_t host_time);

typedef void (*PLVSAudioProcessCallback)(void *context, uint32_t audio_object_id,
                                         int32_t process_id, const char *identity_utf8,
                                         const char *label_utf8, const char *detail_utf8);

#pragma mark - Audio process inventory

static BOOL get_process_pid(AudioObjectID processID, pid_t *outPID) {
  AudioObjectPropertyAddress addr = {
      .mSelector = kAudioProcessPropertyPID,
      .mScope = kAudioObjectPropertyScopeGlobal,
      .mElement = kAudioObjectPropertyElementMain,
  };
  UInt32 size = sizeof(pid_t);
  return AudioObjectGetPropertyData(processID, &addr, 0, NULL, &size, outPID) == noErr;
}

static CFStringRef copy_process_bundle_id(AudioObjectID processID) {
  AudioObjectPropertyAddress addr = {
      .mSelector = kAudioProcessPropertyBundleID,
      .mScope = kAudioObjectPropertyScopeGlobal,
      .mElement = kAudioObjectPropertyElementMain,
  };
  CFStringRef bundleID = NULL;
  UInt32 size = sizeof(bundleID);
  if (AudioObjectGetPropertyData(processID, &addr, 0, NULL, &size, &bundleID) != noErr) {
    return NULL;
  }
  return bundleID;
}

// Helpers embedded inside Chrome/Electron-style bundles should appear as the host application,
// not as a row per renderer. Choose the outermost .app component when one exists.
static NSURL *outermost_application_url(NSURL *executableURL) {
  NSURL *cursor = executableURL.URLByDeletingLastPathComponent;
  NSURL *outermost = nil;
  while (cursor && cursor.path.length > 1) {
    if ([cursor.pathExtension caseInsensitiveCompare:@"app"] == NSOrderedSame) {
      outermost = cursor;
    }
    NSURL *parent = cursor.URLByDeletingLastPathComponent;
    if (!parent || [parent.path isEqualToString:cursor.path]) break;
    cursor = parent;
  }
  return outermost;
}

static NSURL *executable_url_for_pid(pid_t pid, NSRunningApplication *running) {
  if (running.executableURL) return running.executableURL;
  char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
  int length = proc_pidpath(pid, path, sizeof(path));
  if (length <= 0) return nil;
  return [NSURL fileURLWithPath:@(path)];
}

int macos_list_capture_processes(void *context, PLVSAudioProcessCallback callback,
                                 char *err_out, size_t err_cap) {
  if (!callback) {
    if (err_out && err_cap > 0) snprintf(err_out, err_cap, "missing process callback");
    return -1;
  }
  @autoreleasepool {
    AudioObjectPropertyAddress listAddr = {
        .mSelector = kAudioHardwarePropertyProcessObjectList,
        .mScope = kAudioObjectPropertyScopeGlobal,
        .mElement = kAudioObjectPropertyElementMain,
    };
    UInt32 size = 0;
    OSStatus status = AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &listAddr, 0,
                                                     NULL, &size);
    if (status != noErr) {
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "reading Core Audio process list size failed: %d", (int)status);
      }
      return -1;
    }
    NSMutableData *storage = [NSMutableData dataWithLength:size];
    status = AudioObjectGetPropertyData(kAudioObjectSystemObject, &listAddr, 0, NULL, &size,
                                        storage.mutableBytes);
    if (status != noErr) {
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "reading Core Audio process list failed: %d", (int)status);
      }
      return -1;
    }

    AudioObjectID *processes = storage.mutableBytes;
    NSUInteger count = size / sizeof(AudioObjectID);
    pid_t ownPID = NSProcessInfo.processInfo.processIdentifier;
    for (NSUInteger i = 0; i < count; i++) {
      AudioObjectID processObjectID = processes[i];
      pid_t pid = 0;
      if (!get_process_pid(processObjectID, &pid) || pid <= 0 || pid == ownPID) {
        continue;
      }

      NSRunningApplication *running =
          [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      NSURL *executableURL = executable_url_for_pid(pid, running);
      NSURL *applicationURL = outermost_application_url(executableURL);
      NSBundle *applicationBundle = applicationURL ? [NSBundle bundleWithURL:applicationURL] : nil;
      CFStringRef processBundleIDRef = copy_process_bundle_id(processObjectID);
      NSString *processBundleID = CFBridgingRelease(processBundleIDRef);
      NSString *applicationBundleID = applicationBundle.bundleIdentifier;
      BOOL userApplication = running.activationPolicy == NSApplicationActivationPolicyRegular;
      if (applicationBundleID.length > 0) {
        for (NSRunningApplication *candidate in
             [NSRunningApplication runningApplicationsWithBundleIdentifier:applicationBundleID]) {
          if (candidate.activationPolicy == NSApplicationActivationPolicyRegular) {
            userApplication = YES;
            break;
          }
        }
      }
      if (!applicationURL || !userApplication ||
          [applicationBundleID isEqualToString:NSBundle.mainBundle.bundleIdentifier]) {
        continue;
      }
      NSString *identity = applicationBundleID ?: processBundleID;
      if (identity.length == 0) identity = applicationURL.path ?: executableURL.path;
      if (identity.length == 0) continue;

      NSString *label = [applicationBundle objectForInfoDictionaryKey:@"CFBundleDisplayName"];
      if (label.length == 0) label = [applicationBundle objectForInfoDictionaryKey:@"CFBundleName"];
      if (label.length == 0) label = running.localizedName;
      if (label.length == 0) label = executableURL.lastPathComponent.stringByDeletingPathExtension;
      if (label.length == 0) label = identity;
      // Window titles require accessibility or screen-capture privileges. Keep the shared field
      // empty instead of exposing an implementation-facing bundle identifier in the picker.
      NSString *detail = @"";

      callback(context, processObjectID, (int32_t)pid, identity.UTF8String ?: "",
               label.UTF8String ?: "Application", detail.UTF8String ?: "");
    }
  }
  return 0;
}

#pragma mark - UID lookup

static CFStringRef cfstr_from_cstr(const char *s) {
  if (!s) return NULL;
  return CFStringCreateWithCString(kCFAllocatorDefault, s, kCFStringEncodingUTF8);
}

static OSStatus get_cf_string_property(AudioObjectID obj, AudioObjectPropertySelector selector,
                                       CFStringRef *out) {
  AudioObjectPropertyAddress addr = {
      .mSelector = selector,
      .mScope = kAudioObjectPropertyScopeGlobal,
      .mElement = kAudioObjectPropertyElementMain,
  };
  UInt32 size = sizeof(CFStringRef);
  return AudioObjectGetPropertyData(obj, &addr, 0, NULL, &size, out);
}

static UInt32 output_channel_count(AudioObjectID deviceID) {
  AudioObjectPropertyAddress addr = {
      .mSelector = kAudioDevicePropertyStreamConfiguration,
      .mScope = kAudioDevicePropertyScopeOutput,
      .mElement = kAudioObjectPropertyElementMain,
  };
  UInt32 propSize = 0;
  if (AudioObjectGetPropertyDataSize(deviceID, &addr, 0, NULL, &propSize) != noErr || propSize == 0) {
    return 0;
  }
  AudioBufferList *bufList = (AudioBufferList *)malloc(propSize);
  if (!bufList) {
    return 0;
  }
  UInt32 useSize = propSize;
  OSStatus st = AudioObjectGetPropertyData(deviceID, &addr, 0, NULL, &useSize, bufList);
  UInt32 ch = 0;
  if (st == noErr) {
    for (UInt32 i = 0; i < bufList->mNumberBuffers; i++) {
      ch += bufList->mBuffers[i].mNumberChannels;
    }
  }
  free(bufList);
  return ch;
}

static int copy_cfstring_utf8(CFStringRef cf, char *out, size_t out_cap) {
  if (!cf || !out || out_cap < 2) {
    return -1;
  }
  if (!CFStringGetCString(cf, out, out_cap, kCFStringEncodingUTF8)) {
    return -1;
  }
  return 0;
}

int macos_default_output_uid(char *out_uid, size_t out_cap) {
  if (!out_uid || out_cap < 2) {
    return -1;
  }
  AudioObjectPropertyAddress addr = {
      .mSelector = kAudioHardwarePropertyDefaultOutputDevice,
      .mScope = kAudioObjectPropertyScopeGlobal,
      .mElement = kAudioObjectPropertyElementMain,
  };
  AudioObjectID dev = kAudioObjectUnknown;
  UInt32 size = sizeof(dev);
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, &dev) != noErr ||
      dev == kAudioObjectUnknown) {
    return -1;
  }
  CFStringRef uidCF = NULL;
  if (get_cf_string_property(dev, kAudioDevicePropertyDeviceUID, &uidCF) != noErr || !uidCF) {
    return -1;
  }
  int rc = copy_cfstring_utf8(uidCF, out_uid, out_cap);
  CFRelease(uidCF);
  return rc;
}

#pragma mark - IO proc + tap lifecycle

typedef struct {
  AudioObjectID tap_id;
  AudioObjectID aggregate_id;
  AudioDeviceIOProcID io_proc_id;
  void *pcm_userdata;
  PLVSTapPcmCallback pcm_callback;
  float *interleave_buf;
  size_t interleave_buf_capacity;
} TapHandle;

static OSStatus tap_io_proc(AudioObjectID inDevice, const AudioTimeStamp *inNow,
                             const AudioBufferList *inInputData,
                             const AudioTimeStamp *inInputTime, AudioBufferList *outOutputData,
                             const AudioTimeStamp *inOutputTime, void *inClientData) {
  (void)inDevice;
  (void)inNow;
  (void)outOutputData;
  (void)inOutputTime;
  TapHandle *tap = (TapHandle *)inClientData;
  if (!tap || !inInputData || !tap->pcm_userdata) {
    return noErr;
  }

  uint64_t host_time = inInputTime && (inInputTime->mFlags & kAudioTimeStampHostTimeValid)
                           ? inInputTime->mHostTime
                           : 0;
  if (inInputData->mNumberBuffers == 1) {
    const AudioBuffer *buf = &inInputData->mBuffers[0];
    if (!buf->mData || buf->mDataByteSize == 0 || buf->mNumberChannels == 0) {
      return noErr;
    }
    UInt32 channels = buf->mNumberChannels;
    UInt32 frame_count = (UInt32)(buf->mDataByteSize / (channels * sizeof(float)));
    tap->pcm_callback(tap->pcm_userdata, (const float *)buf->mData, frame_count, channels, host_time);
    return noErr;
  }

  // Non-interleaved: verify consistency across buffers, then interleave into scratch buffer.
  UInt32 nbufs = inInputData->mNumberBuffers;
  UInt32 total_ch = 0;
  UInt32 frame_count = 0;
  for (UInt32 i = 0; i < nbufs; i++) {
    const AudioBuffer *buf = &inInputData->mBuffers[i];
    if (!buf->mData || buf->mDataByteSize == 0 || buf->mNumberChannels == 0) {
      return noErr;
    }
    UInt32 ch = buf->mNumberChannels;
    UInt32 fc = (UInt32)(buf->mDataByteSize / (ch * sizeof(float)));
    if (i == 0) {
      frame_count = fc;
    } else if (fc != frame_count) {
      return noErr;
    }
    total_ch += ch;
  }
  if (frame_count == 0 || total_ch == 0) {
    return noErr;
  }
  if ((size_t)frame_count * total_ch > tap->interleave_buf_capacity) {
    return noErr;
  }

  float *dst = tap->interleave_buf;
  UInt32 ch_offset = 0;
  for (UInt32 i = 0; i < nbufs; i++) {
    const AudioBuffer *buf = &inInputData->mBuffers[i];
    UInt32 buf_ch = buf->mNumberChannels;
    const float *src = (const float *)buf->mData;
    for (UInt32 f = 0; f < frame_count; f++) {
      for (UInt32 c = 0; c < buf_ch; c++) {
        dst[f * total_ch + ch_offset + c] = src[f * buf_ch + c];
      }
    }
    ch_offset += buf_ch;
  }

  tap->pcm_callback(tap->pcm_userdata, tap->interleave_buf, frame_count, total_ch, host_time);
  return noErr;
}

// Called once on the dedicated meter consumer, never on Core Audio's IOProc.
int plvs_meter_thread_qos(void) {
  return pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0);
}

void *macos_tap_create(const char *device_uid_utf8, intptr_t stream_index,
                       const uint32_t *process_object_ids, size_t process_object_count,
                       PLVSTapPcmCallback pcm_callback, void *pcm_userdata, char *err_out,
                       size_t err_cap) {
  if ((!device_uid_utf8 && process_object_count == 0) || !pcm_callback || !pcm_userdata) {
    if (err_out && err_cap > 0) {
      snprintf(err_out, err_cap, "missing device uid or pcm context");
    }
    return NULL;
  }

  @autoreleasepool {
    NSString *uid = device_uid_utf8 ? @(device_uid_utf8) : nil;
    if (device_uid_utf8 && uid.length == 0) {
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "invalid device uid");
      }
      return NULL;
    }

    CATapDescription *tapDesc = nil;
    if (process_object_count > 0) {
      NSMutableArray<NSNumber *> *processes =
          [NSMutableArray arrayWithCapacity:process_object_count];
      for (size_t i = 0; i < process_object_count; i++) {
        [processes addObject:@(process_object_ids[i])];
      }
      tapDesc = uid ? [[CATapDescription alloc] initWithProcesses:processes
                                                   andDeviceUID:uid
                                                     withStream:(NSInteger)stream_index]
                    : [[CATapDescription alloc] initStereoMixdownOfProcesses:processes];
    } else {
      tapDesc = [[CATapDescription alloc] initExcludingProcesses:@[]
                                                    andDeviceUID:uid
                                                      withStream:(NSInteger)stream_index];
    }
    if (!tapDesc) {
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "CATapDescription init failed");
      }
      return NULL;
    }
    [tapDesc setName:@"PLVSTap"];
    [tapDesc setPrivate:YES];
    [tapDesc setMuteBehavior:CATapUnmuted];

    AudioObjectID tap_id = kAudioObjectUnknown;
    OSStatus status = AudioHardwareCreateProcessTap(tapDesc, &tap_id);
    if (status != noErr) {
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "AudioHardwareCreateProcessTap failed: %d", (int)status);
      }
      return NULL;
    }

    NSString *tapUUID = [tapDesc.UUID UUIDString];
    NSString *aggUidStr = [[NSUUID UUID] UUIDString];

    // Use CoreFoundation APIs: NSDictionary literals + (__bridge NSString *)kAudio* keys
    // can be rejected as "char *" on some SDK / flag combinations.
    CFStringRef kSubTapUID = cfstr_from_cstr(kAudioSubTapUIDKey);
    if (!kSubTapUID) {
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "failed to create CFString key: kAudioSubTapUIDKey");
      }
      return NULL;
    }
    CFDictionaryRef tapEntry = CFDictionaryCreate(
        kCFAllocatorDefault,
        (const void *[]){kSubTapUID},
        (const void *[]){(__bridge CFStringRef)tapUUID},
        1,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks);
    CFRelease(kSubTapUID);
    if (!tapEntry) {
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "CFDictionaryCreate(tapEntry) failed");
      }
      return NULL;
    }

    CFArrayRef tapList =
        CFArrayCreate(kCFAllocatorDefault, (const void *[]){tapEntry}, 1, &kCFTypeArrayCallBacks);
    CFRelease(tapEntry);
    if (!tapList) {
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "CFArrayCreate(tapList) failed");
      }
      return NULL;
    }

    CFStringRef kAggName = cfstr_from_cstr(kAudioAggregateDeviceNameKey);
    CFStringRef kAggUID = cfstr_from_cstr(kAudioAggregateDeviceUIDKey);
    CFStringRef kAggPrivate = cfstr_from_cstr(kAudioAggregateDeviceIsPrivateKey);
    CFStringRef kAggTapList = cfstr_from_cstr(kAudioAggregateDeviceTapListKey);
    CFStringRef kAggTapAutoStart = cfstr_from_cstr(kAudioAggregateDeviceTapAutoStartKey);
    if (!kAggName || !kAggUID || !kAggPrivate || !kAggTapList || !kAggTapAutoStart) {
      if (kAggName) CFRelease(kAggName);
      if (kAggUID) CFRelease(kAggUID);
      if (kAggPrivate) CFRelease(kAggPrivate);
      if (kAggTapList) CFRelease(kAggTapList);
      if (kAggTapAutoStart) CFRelease(kAggTapAutoStart);
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "failed to create CFString aggregate device keys");
      }
      return NULL;
    }

    const void *aggKeys[] = {
        kAggName,
        kAggUID,
        kAggPrivate,
        kAggTapList,
        kAggTapAutoStart,
    };
    const void *aggValues[] = {
        CFSTR("PLVSTapAggregate"),
        (__bridge CFStringRef)aggUidStr,
        kCFBooleanTrue,
        tapList,
        kCFBooleanTrue,
    };
    CFDictionaryRef aggDesc = CFDictionaryCreate(
        kCFAllocatorDefault, aggKeys, aggValues, 5, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFRelease(kAggName);
    CFRelease(kAggUID);
    CFRelease(kAggPrivate);
    CFRelease(kAggTapList);
    CFRelease(kAggTapAutoStart);
    CFRelease(tapList);
    if (!aggDesc) {
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "CFDictionaryCreate(aggDesc) failed");
      }
      return NULL;
    }

    AudioObjectID aggregate_id = kAudioObjectUnknown;
    status = AudioHardwareCreateAggregateDevice(aggDesc, &aggregate_id);
    CFRelease(aggDesc);
    if (status != noErr) {
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "AudioHardwareCreateAggregateDevice failed: %d", (int)status);
      }
      return NULL;
    }

    TapHandle *h = (TapHandle *)calloc(1, sizeof(TapHandle));
    if (!h) {
      AudioHardwareDestroyAggregateDevice(aggregate_id);
      AudioHardwareDestroyProcessTap(tap_id);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "calloc failed");
      }
      return NULL;
    }
    h->tap_id = tap_id;
    h->aggregate_id = aggregate_id;
    h->pcm_userdata = pcm_userdata;
    h->pcm_callback = pcm_callback;
    h->interleave_buf_capacity = 2048 * 16;
    h->interleave_buf = (float *)malloc(h->interleave_buf_capacity * sizeof(float));
    if (!h->interleave_buf) {
      AudioHardwareDestroyAggregateDevice(aggregate_id);
      AudioHardwareDestroyProcessTap(tap_id);
      free(h);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "failed to allocate interleave scratch buffer");
      }
      return NULL;
    }

    status = AudioDeviceCreateIOProcID(aggregate_id, tap_io_proc, h, &h->io_proc_id);
    if (status != noErr) {
      AudioHardwareDestroyAggregateDevice(aggregate_id);
      AudioHardwareDestroyProcessTap(tap_id);
      free(h->interleave_buf);
      free(h);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "AudioDeviceCreateIOProcID failed: %d", (int)status);
      }
      return NULL;
    }

    status = AudioDeviceStart(aggregate_id, h->io_proc_id);
    if (status != noErr) {
      AudioDeviceDestroyIOProcID(aggregate_id, h->io_proc_id);
      AudioHardwareDestroyAggregateDevice(aggregate_id);
      AudioHardwareDestroyProcessTap(tap_id);
      free(h->interleave_buf);
      free(h);
      if (err_out && err_cap > 0) {
        snprintf(err_out, err_cap, "AudioDeviceStart failed: %d", (int)status);
      }
      return NULL;
    }

    return h;
  }
}

bool macos_process_is_running_output(uint32_t process_id) {
  AudioObjectPropertyAddress address = {
      kAudioProcessPropertyIsRunningOutput,
      kAudioObjectPropertyScopeGlobal,
      kAudioObjectPropertyElementMain,
  };
  UInt32 running = 0;
  UInt32 size = sizeof(running);
  return AudioObjectGetPropertyData(process_id, &address, 0, NULL, &size, &running) == noErr &&
         running != 0;
}

int macos_tap_format(void *opaque, uint32_t *sample_rate, uint32_t *channels) {
  TapHandle *tap = opaque;
  if (!tap || !sample_rate || !channels) return -1;
  AudioObjectPropertyAddress address = {
      kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain,
  };
  AudioStreamBasicDescription format = {0};
  UInt32 size = sizeof(format);
  OSStatus status = AudioObjectGetPropertyData(tap->tap_id, &address, 0, NULL, &size, &format);
  if (status != noErr || format.mSampleRate < 1 || format.mSampleRate > UINT32_MAX) return -1;
  *sample_rate = (uint32_t)format.mSampleRate;
  *channels = format.mChannelsPerFrame;
  return 0;
}

void macos_tap_destroy(void *opaque, void **out_pcm_userdata) {
  TapHandle *h = (TapHandle *)opaque;
  if (!h) {
    if (out_pcm_userdata) {
      *out_pcm_userdata = NULL;
    }
    return;
  }
  if (h->io_proc_id) {
    AudioDeviceStop(h->aggregate_id, h->io_proc_id);
    AudioDeviceDestroyIOProcID(h->aggregate_id, h->io_proc_id);
    h->io_proc_id = NULL;
  }
  if (h->aggregate_id != kAudioObjectUnknown) {
    AudioHardwareDestroyAggregateDevice(h->aggregate_id);
    h->aggregate_id = kAudioObjectUnknown;
  }
  if (h->tap_id != kAudioObjectUnknown) {
    AudioHardwareDestroyProcessTap(h->tap_id);
    h->tap_id = kAudioObjectUnknown;
  }
  if (out_pcm_userdata) {
    *out_pcm_userdata = h->pcm_userdata;
  }
  if (h->interleave_buf) {
    free(h->interleave_buf);
    h->interleave_buf = NULL;
  }
  free(h);
}

// Output streams on the device, or -1 when the UID does not resolve. An aggregate device exposes
// one stream per member; the device-specific tap captures only stream 0 of them.
int macos_output_stream_count(const char *uid_utf8) {
  if (!uid_utf8) return -1;
  CFStringRef uid = cfstr_from_cstr(uid_utf8);
  if (!uid) return -1;
  AudioDeviceID device = kAudioObjectUnknown;
  AudioObjectPropertyAddress address = {kAudioHardwarePropertyTranslateUIDToDevice,
      kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
  UInt32 size = sizeof(device);
  OSStatus status = AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof(uid), &uid,
                                               &size, &device);
  CFRelease(uid);
  if (status != noErr || device == kAudioObjectUnknown) return -1;
  address.mSelector = kAudioDevicePropertyStreams;
  address.mScope = kAudioDevicePropertyScopeOutput;
  size = 0;
  if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) != noErr) return -1;
  return (int)(size / sizeof(AudioStreamID));
}

// A multi-output device ("stacked" aggregate) exposes one stereo stream while the audio goes to
// its members. Tapping it folds the first member's channels into that stream, which reads
// 20*log10(channels / 2) dB low on a multichannel member (16 channels: -18 dB). Tapping the first
// active member reads the real level, so capture redirects there. Writes that member's UID and
// returns 1; returns 0 for any other device and -1 on error. Ordinary aggregate devices (not
// stacked) return 0 and stay refused as multi-stream devices.
int macos_multi_output_first_member_uid(const char *uid_utf8, char *out_uid, size_t out_cap) {
  if (!uid_utf8 || !out_uid || out_cap < 2) return -1;
  CFStringRef uid = cfstr_from_cstr(uid_utf8);
  if (!uid) return -1;
  AudioDeviceID device = kAudioObjectUnknown;
  AudioObjectPropertyAddress address = {kAudioHardwarePropertyTranslateUIDToDevice,
      kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
  UInt32 size = sizeof(device);
  OSStatus status = AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof(uid), &uid,
                                               &size, &device);
  CFRelease(uid);
  if (status != noErr || device == kAudioObjectUnknown) return -1;

  UInt32 transport = 0;
  address.mSelector = kAudioDevicePropertyTransportType;
  size = sizeof(transport);
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &transport) != noErr ||
      transport != kAudioDeviceTransportTypeAggregate) {
    return 0;
  }

  CFDictionaryRef composition = NULL;
  address.mSelector = kAudioAggregateDevicePropertyComposition;
  size = sizeof(composition);
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &composition) != noErr ||
      !composition) {
    return -1;
  }
  int stacked = 0;
  CFTypeRef stackedValue = CFDictionaryGetValue(composition, CFSTR(kAudioAggregateDeviceIsStackedKey));
  // Audio MIDI Setup stores the flag as a CFBoolean; accept a CFNumber as well.
  if (stackedValue && CFGetTypeID(stackedValue) == CFBooleanGetTypeID()) {
    stacked = CFBooleanGetValue((CFBooleanRef)stackedValue) ? 1 : 0;
  } else if (stackedValue && CFGetTypeID(stackedValue) == CFNumberGetTypeID()) {
    CFNumberGetValue((CFNumberRef)stackedValue, kCFNumberIntType, &stacked);
  }
  CFRelease(composition);
  if (!stacked) return 0;

  address.mSelector = kAudioAggregateDevicePropertyActiveSubDeviceList;
  size = 0;
  if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) != noErr ||
      size < sizeof(AudioObjectID)) {
    return -1;
  }
  AudioObjectID *members = malloc(size);
  if (!members) return -1;
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, members) != noErr) {
    free(members);
    return -1;
  }
  AudioObjectID first = members[0];
  free(members);

  CFStringRef memberUid = NULL;
  if (get_cf_string_property(first, kAudioDevicePropertyDeviceUID, &memberUid) != noErr ||
      !memberUid) {
    return -1;
  }
  int copied = copy_cfstring_utf8(memberUid, out_uid, out_cap);
  CFRelease(memberUid);
  return copied == 0 ? 1 : -1;
}

// A device-bound process tap has the format of its output stream. Bind only when
// all render clients in this application share one unambiguous output.
int macos_application_output(const uint32_t *processes, size_t count, char *uid, size_t capacity, double *rate) {
  AudioObjectPropertyAddress address = {kAudioProcessPropertyDevices,
      kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain};
  AudioDeviceID output = kAudioObjectUnknown;
  for (size_t i = 0; i < count; ++i) {
    UInt32 size = 0;
    // A helper may exit between process enumeration and either property read.
    OSStatus status = AudioObjectGetPropertyDataSize(processes[i], &address, 0, NULL, &size);
    if (status == kAudioHardwareBadObjectError) continue;
    if (status != noErr) return 0; // No reliable observation during a device transition.
    if (size == 0) continue;
    AudioDeviceID device = kAudioObjectUnknown;
    if (size != sizeof(device)) return -1;
    status = AudioObjectGetPropertyData(processes[i], &address, 0, NULL, &size, &device);
    if (status == kAudioHardwareBadObjectError || (status == noErr && size == 0)) continue;
    if (status != noErr) return 0;
    if (size != sizeof(device) || device == kAudioObjectUnknown ||
        (output != kAudioObjectUnknown && output != device)) return -1;
    output = device;
  }
  CFStringRef value = NULL;
  if (!output) return 0; // Idle processes can temporarily release every render device.
  if (get_cf_string_property(output, kAudioDevicePropertyDeviceUID, &value) != noErr ||
      !value) return -1;
  int copied = copy_cfstring_utf8(value, uid, capacity);
  CFRelease(value);
  if (copied != 0) return -1;
  char member[1024];
  int stacked = macos_multi_output_first_member_uid(uid, member, sizeof(member));
  if (stacked < 0) return -1;
  if (stacked == 1) {
    CFStringRef memberUid = cfstr_from_cstr(member);
    if (!memberUid) return -1;
    address.mSelector = kAudioHardwarePropertyTranslateUIDToDevice;
    address.mScope = kAudioObjectPropertyScopeGlobal;
    UInt32 size = sizeof(output);
    OSStatus status = AudioObjectGetPropertyData(kAudioObjectSystemObject, &address,
        sizeof(memberUid), &memberUid, &size, &output);
    CFRelease(memberUid);
    if (status != noErr || !output || strlcpy(uid, member, capacity) >= capacity) return -1;
  }
  address.mSelector = kAudioDevicePropertyNominalSampleRate;
  address.mScope = kAudioObjectPropertyScopeGlobal;
  UInt32 size = sizeof(*rate);
  if (AudioObjectGetPropertyData(output, &address, 0, NULL, &size, rate) != noErr) return -1;
  int channels = (int)output_channel_count(output);
  return channels > 0 ? channels : -1;
}

// Read-only speaker metadata for the same first stream the device-specific tap captures.
// Device layouts index all output channels, so reject multi-stream devices rather than
// applying device-wide indices to a stream-local PCM buffer.
int macos_output_channel_labels(const char *uid_utf8, uint32_t channels, uint32_t *labels) {
  if (!uid_utf8 || !labels || channels == 0 || channels > 64) return -1;
  CFStringRef uid = cfstr_from_cstr(uid_utf8);
  if (!uid) return -1;
  AudioDeviceID device = kAudioObjectUnknown;
  AudioObjectPropertyAddress address = {kAudioHardwarePropertyTranslateUIDToDevice,
      kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
  UInt32 size = sizeof(device);
  OSStatus status = AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof(uid), &uid,
                                               &size, &device);
  CFRelease(uid);
  if (status != noErr || device == kAudioObjectUnknown) return -1;
  address.mSelector = kAudioDevicePropertyStreams;
  address.mScope = kAudioDevicePropertyScopeOutput;
  size = 0;
  if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) != noErr ||
      size != sizeof(AudioStreamID) || output_channel_count(device) != channels) return -1;
  for (UInt32 i = 0; i < channels; i++) labels[i] = kAudioChannelLabel_Unknown;

  address.mSelector = kAudioDevicePropertyPreferredChannelLayout;
  size = 0;
  if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) == noErr &&
      size >= offsetof(AudioChannelLayout, mChannelDescriptions) && size < 65536) {
    AudioChannelLayout *layout = calloc(1, size);
    if (!layout) return -1;
    status = AudioObjectGetPropertyData(device, &address, 0, NULL, &size, layout);
    if (status == noErr && layout->mChannelLayoutTag != kAudioChannelLayoutTag_UseChannelDescriptions) {
      AudioFormatPropertyID property = layout->mChannelLayoutTag == kAudioChannelLayoutTag_UseChannelBitmap
          ? kAudioFormatProperty_ChannelLayoutForBitmap : kAudioFormatProperty_ChannelLayoutForTag;
      UInt32 specifier = layout->mChannelLayoutTag == kAudioChannelLayoutTag_UseChannelBitmap
          ? layout->mChannelBitmap : layout->mChannelLayoutTag;
      UInt32 expandedSize = 0;
      if (AudioFormatGetPropertyInfo(property, sizeof(specifier), &specifier, &expandedSize) == noErr &&
          expandedSize >= offsetof(AudioChannelLayout, mChannelDescriptions) && expandedSize < 65536) {
        AudioChannelLayout *expanded = calloc(1, expandedSize);
        if (expanded && AudioFormatGetProperty(property, sizeof(specifier), &specifier,
                                               &expandedSize, expanded) == noErr) {
          free(layout);
          layout = expanded;
          size = expandedSize;
        } else { free(expanded); status = -1; }
      } else { status = -1; }
    }
    if (status == noErr && layout->mChannelLayoutTag == kAudioChannelLayoutTag_UseChannelDescriptions &&
        layout->mNumberChannelDescriptions == channels &&
        size >= offsetof(AudioChannelLayout, mChannelDescriptions) + channels * sizeof(AudioChannelDescription)) {
      for (UInt32 i = 0; i < channels; i++) labels[i] = layout->mChannelDescriptions[i].mChannelLabel;
      // Some built-in outputs report two unknown labels here but expose a valid stereo pair.
      // Only consult that pair when it can account for the entire unlabeled output.
      if (channels != 2 || labels[0] != kAudioChannelLabel_Unknown ||
          labels[1] != kAudioChannelLabel_Unknown) {
        free(layout);
        return 0;
      }
    }
    free(layout);
  }
  // A preferred stereo pair is partial metadata, never proof that the remaining tracks are unused.
  address.mSelector = kAudioDevicePropertyPreferredChannelsForStereo;
  UInt32 stereo[2] = {0, 0};
  size = sizeof(stereo);
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, stereo) != noErr ||
      size != sizeof(stereo) ||
      stereo[0] == 0 || stereo[1] == 0 || stereo[0] > channels || stereo[1] > channels ||
      stereo[0] == stereo[1]) return -1;
  labels[stereo[0] - 1] = kAudioChannelLabel_Left;
  labels[stereo[1] - 1] = kAudioChannelLabel_Right;
  return 1;
}
