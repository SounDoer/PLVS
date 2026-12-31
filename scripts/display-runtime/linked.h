// Linked mode receives only framed fixtures over private pipes. Keep the
// AppKit queue independent of the serial JavaScriptCore queue.
static void reply(NSString *line) {
  printf("%s\n", line.UTF8String);
  fflush(stdout);
}

static void runLinked(WKWebView *web, NSPanel *panel, NSString *script) {
  dispatch_queue_t queue = dispatch_queue_create("probe.linked", DISPATCH_QUEUE_SERIAL);
  __block JSContext *ctx;
  char *line = NULL;
  size_t capacity = 0;
  int phase = 0;
  while (getline(&line, &capacity, stdin) > 0) {
    @autoreleasepool {
      char kind = line[0];
      require(line[1] == ' ' && strchr("BDFSRAWT", kind), @"Invalid fixture");
      line[strcspn(line, "\n")] = 0;
      NSString *encoded = @(line + 2);
      if (strchr("DWT", kind)) {
        dispatch_async(dispatch_get_main_queue(), ^{
          [web callAsyncJavaScript:@"await desktopFrame(kind, body)"
            arguments:@{@"body":encoded, @"kind":[NSString stringWithFormat:@"%c",kind]}
            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *error) {
              (void)value;
              require(!error, error.description);
            }];
        });
        continue;
      }
      if (kind == 'B') {
        positionPanel(panel, ++phase, YES);
        [NSThread sleepForTimeInterval:0.3];
      }
      dispatch_sync(queue, ^{
        @autoreleasepool {
          if (kind == 'R') {
            [ctx[@"closeLinked"] callWithArguments:@[]];
            ctx = nil;
            reply(@"retired");
            return;
          }
          if (kind == 'B') {
            require(!ctx, @"Old publisher is still attached");
            ctx = startContext(script, 0, @"idle", queue, queue);
            ctx[@"reply"] = ^(NSString *message) { reply(message); };
          }
          NSString *method = kind == 'B' ? @"begin" : kind == 'S' ? @"stop" :
                             kind == 'A' ? @"accepted" : @"frame";
          [ctx[method] callWithArguments:@[encoded]];
        }
      });
    }
  }
  free(line);
  dispatch_sync(queue, ^{
    [ctx[@"closeLinked"] callWithArguments:@[]];
    ctx = nil;
  });
}
