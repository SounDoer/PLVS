// Nonactivating WebKit panel. Only synthetic ticks cross the window boundary.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import "context.h"

static void positionPanel(NSPanel *panel, int phase, BOOL minimize) {
  BOOL hidden = phase % 2;
  dispatch_sync(dispatch_get_main_queue(), ^{
    if (minimize && phase == 1) [panel miniaturize:nil];
    else if (minimize && phase == 2) [panel deminiaturize:nil];
    else if (hidden) [panel orderOut:nil];
    else [panel orderFront:nil];
  });
  __block BOOL confirmed = NO;
  double limit = now() + 3000;
  do {
    [NSThread sleepForTimeInterval:0.02];
    dispatch_sync(dispatch_get_main_queue(), ^{
      require(!panel.keyWindow, @"Unexpected key window");
      confirmed = minimize && phase == 1 ? panel.miniaturized :
        (!panel.miniaturized && panel.visible != hidden);
    });
    require(now() < limit, @"Incorrect panel state");
  } while (!confirmed);
}

#import "linked.h"

@interface ProbePanel : NSPanel
@end
@implementation ProbePanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface Ready : NSObject <WKScriptMessageHandler, WKURLSchemeHandler>
@property(nonatomic) BOOL loaded;
@property(nonatomic, strong) NSMutableArray *completed;
@end
@implementation Ready
// Model only the WebKit response boundary. A fixed in-memory body carries
// the sequence and padding to match the earlier 30,040-byte PCM fixture.
- (void)webView:(WKWebView *)web startURLSchemeTask:(id<WKURLSchemeTask>)task {
  (void)web;
  NSURL *url = task.request.URL;
  uint32_t seq = url.lastPathComponent.intValue;
  require([url.host isEqual:@"fixture"] && seq > 0, @"Invalid probe request");
  NSMutableData *data = [NSMutableData dataWithLength:30040];
  memcpy(data.mutableBytes, &seq, sizeof(seq));
  NSURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:url statusCode:200
    HTTPVersion:@"HTTP/1.1" headerFields:@{@"Content-Type":@"application/octet-stream",
      @"Cache-Control":@"no-store", @"Access-Control-Allow-Origin":@"*"}];
  [task didReceiveResponse:response];
  [task didReceiveData:data];
  [task didFinish];
  [self.completed addObject:@[@(seq), @(now())]];
}
- (void)webView:(WKWebView *)web stopURLSchemeTask:(id<WKURLSchemeTask>)task {
  (void)web;
  (void)task;
  require(NO, @"Unexpected cancellation");
}
- (void)userContentController:(WKUserContentController *)controller
     didReceiveScriptMessage:(WKScriptMessage *)message {
  (void)controller;
  if (self.loaded) { reply(message.body); return; }
  require([message.body isEqual:@"ready"], [message.body description]);
  self.loaded = YES;
}
@end

static NSString *readBundle(const char *path) {
  NSString *text = [NSString stringWithContentsOfFile:@(path)
                                            encoding:NSUTF8StringEncoding error:nil];
  require(text != nil, @"Missing bundle");
  return text;
}

static void run(WKWebView *web, NSPanel *panel, NSString *script, int hold, BOOL minimize, Ready *handler) {
  dispatch_queue_t queue = dispatch_queue_create("probe.external", DISPATCH_QUEUE_SERIAL);
  dispatch_semaphore_t credit = dispatch_semaphore_create(120);
  dispatch_semaphore_t windowCredit = dispatch_semaphore_create(120);
  NSMutableArray *sent = [NSMutableArray array], *source = [NSMutableArray array];
  __block JSContext *ctx;
  __block NSString *result;
  dispatch_sync(queue, ^{
    ctx = startContext(script, 1, @"encode", queue, queue);
    ctx[@"observeSend"] = ^(int index, int seq) {
      require(index == 0, @"Unexpected publisher");
      [sent addObject:@[@(seq), @(now())]];
    };
  });
  BOOL fetch = handler.completed != nil;
  int seq = 0;
  for (int phase = 0; phase < 4; phase++) {
    BOOL hidden = phase % 2, quiet = phase == 3;
    positionPanel(panel, phase, minimize);
    double start = now();
    for (int i = 1; i <= (hidden ? hold : 250); i++) {
      @autoreleasepool {
        waitUntil(start + 20 * i);
        double time = now();
        int current = ++seq;
        [source addObject:@[@(current), @(time)]];
        require(!dispatch_semaphore_wait(credit, DISPATCH_TIME_NOW), @"External queue full");
        dispatch_async(queue, ^{
          @autoreleasepool {
            [ctx[@"input"] callWithArguments:@[@(current), @(time)]];
            dispatch_semaphore_signal(credit);
          }
        });
        if (!quiet) {
          require(!dispatch_semaphore_wait(windowCredit, DISPATCH_TIME_NOW), @"Window queue full");
          dispatch_async(dispatch_get_main_queue(), ^{
            [web evaluateJavaScript:[NSString stringWithFormat:@"tick(%d,%d)", current, fetch]
                 completionHandler:^(id value, NSError *error) {
              (void)value;
              require(!error, error.description);
              dispatch_semaphore_signal(windowCredit);
            }];
          });
        }
      }
    }
    if (phase == 2) {
      // Stop the two window publishers before the no-traffic hold.
      [NSThread sleepForTimeInterval:0.25];
      dispatch_semaphore_t collected = dispatch_semaphore_create(0);
      dispatch_async(dispatch_get_main_queue(), ^{
        [web evaluateJavaScript:@"collect()" completionHandler:^(id value, NSError *error) {
          require(!error && [value isKindOfClass:NSString.class], error.description ?: @"Missing trace");
          result = value;
          dispatch_semaphore_signal(collected);
        }];
      });
      require(!dispatch_semaphore_wait(collected, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)),
              @"Missing WebKit summary");
    }
  }
  drain(queue, ctx, seq);
  dispatch_sync(queue, ^{
    NSString *peer = closeReaders(ctx);
    ctx = nil;
    NSMutableDictionary *rows = [@{@"source":source, @"sent":sent} mutableCopy];
    if (fetch) rows[@"completed"] = handler.completed;
    NSData *samples = [NSJSONSerialization dataWithJSONObject:rows options:0 error:nil];
    require(samples != nil, @"Missing native trace");
    printf("{\"web\":%s,\"native\":%s,\"peers\":%s}\n", result.UTF8String,
           [[NSString alloc] initWithData:samples encoding:NSUTF8StringEncoding].UTF8String,
           peer.UTF8String);
  });
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    require(argc == 6, @"window native-bundle web-bundle hold-seconds state delivery");
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicyThrottle;
    Ready *handler = [Ready new];
    if (!strcmp(argv[5], "fetch")) {
      handler.completed = [NSMutableArray array];
      [config setURLSchemeHandler:handler forURLScheme:@"probeinput"];
    }
    [config.userContentController addScriptMessageHandler:handler name:@"probe"];
    [config.userContentController addUserScript:[[WKUserScript alloc]
      initWithSource:readBundle(argv[2]) injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
      forMainFrameOnly:YES]];
    NSRect screen = NSScreen.mainScreen.visibleFrame;
    NSRect box = NSMakeRect(NSMinX(screen) + 2, NSMinY(screen) + 2, 12, 12);
    ProbePanel *panel = [[ProbePanel alloc] initWithContentRect:box
      styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel | NSWindowStyleMaskMiniaturizable
      backing:NSBackingStoreBuffered defer:NO];
    panel.releasedWhenClosed = NO;
    panel.ignoresMouseEvents = YES;
    panel.hasShadow = NO;
    panel.hidesOnDeactivate = NO;
    panel.level = NSFloatingWindowLevel;
    panel.alphaValue = 0.04;
    WKWebView *web = [[WKWebView alloc] initWithFrame:panel.contentView.bounds configuration:config];
    panel.contentView = web;
    [panel orderFront:nil];
    [web loadHTMLString:@"<!doctype html><body style='margin:0;overflow:hidden'></body>" baseURL:nil];
    NSString *script = readBundle(argv[1]);
    int hold = atoi(argv[3]) * 50;
    BOOL minimize = !strcmp(argv[4], "minimized");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
      @autoreleasepool {
        __block BOOL loaded = NO;
        double limit = now() + 10e3;
        while (!loaded) {
          [NSThread sleepForTimeInterval:0.05];
          dispatch_sync(dispatch_get_main_queue(), ^{ loaded = handler.loaded; });
          require(now() < limit, @"WebKit did not start");
        }
        if (!strcmp(argv[5], "linked")) runLinked(web, panel, script);
        else run(web, panel, script, hold, minimize, handler);
        dispatch_async(dispatch_get_main_queue(), ^{
          [panel close];
          [NSApp terminate:nil];
        });
      }
    });
    [NSApp run];
  }
  return 0;
}
