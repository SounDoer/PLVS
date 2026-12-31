// macOS scheduling probe only. No AppKit, WebView, capture or network.
#import <Foundation/Foundation.h>
#import <JavaScriptCore/JavaScriptCore.h>
#include <sys/resource.h>
#include <time.h>

static double now(void) {
  return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6;
}

static double cpu(void) {
  return clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) / 1e6;
}

static void require(BOOL ok, NSString *message) {
  if (!ok) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
  }
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    require(argc == 4, @"host bundle mode readers");
    NSString *mode = @(argv[2]);
    int readers = atoi(argv[3]);
    BOOL gateInput = [mode isEqual:@"input"];
    BOOL gateTimer = [mode isEqual:@"timer"];
    dispatch_queue_t ui = dispatch_queue_create("probe.window", DISPATCH_QUEUE_SERIAL);
    dispatch_queue_t runtime = dispatch_queue_create("probe.presentation", DISPATCH_QUEUE_SERIAL);
    dispatch_semaphore_t slots = dispatch_semaphore_create(16);
    __block JSContext *context;
    NSString *script = [NSString stringWithContentsOfFile:@(argv[1])
                                                encoding:NSUTF8StringEncoding error:nil];
    require(script != nil, @"Missing bundle");
    double boot = now();
    dispatch_sync(runtime, ^{
      context = [JSContext new];
      context.exceptionHandler = ^(JSContext *ctx, JSValue *error) {
        (void)ctx;
        require(NO, [NSString stringWithFormat:@"%@\n%@", error, error[@"stack"]]);
      };
      context[@"monotonic"] = ^double { return now(); };
      context[@"blockPresentation"] = ^{
        [NSThread sleepForTimeInterval:0.22];
      };
      __weak JSContext *weakContext = context;
      context[@"wake"] = ^(int token, double ms) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(ms * NSEC_PER_MSEC)),
                       gateTimer ? ui : runtime, ^{
          dispatch_async(runtime, ^{
            @autoreleasepool {
              [weakContext[@"fire"] callWithArguments:@[@(token)]];
            }
          });
        });
      };
      [context evaluateScript:script];
      [context[@"start"] callWithArguments:@[@(readers), mode]];
      require([context[@"ready"] toBool], [context[@"error"] toString]);
    });
    double start = now(), cost = cpu(), last = start, maxGap = 0;
    const int count = 250;
    // One synthetic source. Stalls belong to the window queue only.
    for (int i = 1; readers && i <= count; i++) {
      double wait = start + i * 20 - now();
      if (wait > 0) [NSThread sleepForTimeInterval:wait / 1000];
      double sent = now();
      maxGap = MAX(maxGap, sent - last);
      last = sent;
      if (i % 50 == 25)
        dispatch_async(ui, ^{ [NSThread sleepForTimeInterval:0.2]; });
      require(!dispatch_semaphore_wait(slots, DISPATCH_TIME_NOW), @"Input queue full");
      dispatch_block_t deliver = ^{
        @autoreleasepool {
          [context[@"input"] callWithArguments:@[@(i), @(sent)]];
          dispatch_semaphore_signal(slots);
        }
      };
      if (gateInput) dispatch_async(ui, ^{ dispatch_async(runtime, deliver); });
      else dispatch_async(runtime, deliver);
    }
    if (!readers) [NSThread sleepForTimeInterval:5];
    dispatch_sync(ui, ^{});
    dispatch_sync(runtime, ^{});
    // Model an explicit retirement once the final send has had time to drain.
    [NSThread sleepForTimeInterval:0.08];
    dispatch_sync(runtime, ^{ [context[@"retire"] callWithArguments:@[]]; });
    // A retired reader must not service the 400 ms rediscovery timer.
    [NSThread sleepForTimeInterval:0.55];
    double elapsed = now() - start;
    double processCpu = cpu() - cost;
    dispatch_sync(runtime, ^{
      JSValue *summary = [context[@"finish"] callWithArguments:@[]];
      require([summary isString], @"Missing result");
      struct rusage usage = {0};
      getrusage(RUSAGE_SELF, &usage);
      printf("{\"mode\":\"%s\",\"readers\":%d,\"bootMs\":%.2f,\"elapsedMs\":%.2f,"
             "\"cpuMs\":%.2f,\"maxRssMiB\":%.2f,\"sourceGapMs\":%.2f,\"result\":%s}\n",
             mode.UTF8String, readers, start - boot, elapsed, processCpu,
             usage.ru_maxrss / 1048576., maxGap, summary.toString.UTF8String);
      context = nil;
    });
  }
  return 0;
}
