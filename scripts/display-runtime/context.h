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
