#import <Foundation/Foundation.h>
#import <JavaScriptCore/JavaScriptCore.h>
#import <mach/mach.h>
#include <sys/resource.h>
#include <time.h>

static double now(void) {
  return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6;
}

static inline double cpu(void) {
  return clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) / 1e6;
}

static void require(BOOL ok, NSString *message) {
  if (!ok) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
  }
}

static JSContext *startContext(NSString *script, int readers, NSString *mode,
                               dispatch_queue_t runtime, dispatch_queue_t timerQueue) {
  JSContext *context = [JSContext new];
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
                   timerQueue, ^{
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
  return context;
}

static inline task_vm_info_data_t memory(void) {
  task_vm_info_data_t info = {0};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  require(task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) == KERN_SUCCESS,
          @"Cannot read own physical footprint");
  return info;
}

static inline void waitUntil(double target) {
  double ms = target - now();
  if (ms > 0) [NSThread sleepForTimeInterval:ms / 1000];
}

static inline NSString *closeReaders(JSContext *ctx) {
  [ctx[@"retire"] callWithArguments:@[]];
  JSValue *summary = [ctx[@"finish"] callWithArguments:@[]];
  require([summary isString], @"Missing retirement result");
  return summary.toString;
}

static inline void drain(dispatch_queue_t queue, JSContext *ctx, int seq) {
  double deadline = now() + 500;
  __block BOOL done = NO;
  do {
    dispatch_sync(queue, ^{
      @autoreleasepool {
        done = [ctx[@"caughtUp"] callWithArguments:@[@(seq)]].toBool;
      }
    });
    require(now() < deadline, @"Reader failed to drain");
    if (!done) [NSThread sleepForTimeInterval:0.001];
  } while (!done);
}
