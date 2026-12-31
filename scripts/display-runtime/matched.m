// The same clock drives the local display and the external audiences.
// All work is in process. The only cross-queue input is the observation index.
#import "context.h"

static void push(dispatch_queue_t queue, JSContext *ctx, int seq, double sent,
                 dispatch_semaphore_t slots) {
  require(!dispatch_semaphore_wait(slots, DISPATCH_TIME_NOW), @"Input queue full");
  dispatch_async(queue, ^{
    @autoreleasepool {
      [ctx[@"input"] callWithArguments:@[@(seq), @(sent)]];
      dispatch_semaphore_signal(slots);
    }
  });
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    require(argc == 5, @"matched bundle placement audiences workload");
    NSString *script = [NSString stringWithContentsOfFile:@(argv[1])
                                                encoding:NSUTF8StringEncoding error:nil];
    require(script != nil, @"Missing bundle");
    NSString *placement = @(argv[2]);
    int audiences = atoi(argv[3]);
    BOOL split = [placement isEqual:@"split"];
    BOOL trace = !strcmp(argv[4], "trace");
    BOOL pause = !strcmp(argv[4], "pause");
    int count = trace ? 75 : pause ? 150 : 200;
    dispatch_queue_t local = dispatch_queue_create("probe.local", DISPATCH_QUEUE_SERIAL);
    dispatch_queue_t send = split ? dispatch_queue_create("probe.send", DISPATCH_QUEUE_SERIAL) : local;
    dispatch_semaphore_t localSlots = dispatch_semaphore_create(16);
    dispatch_semaphore_t sendSlots = dispatch_semaphore_create(16);
    __block JSContext *desktop, *publishers;
    double boot = now();
    if (split) dispatch_sync(local, ^{
      desktop = startContext(script, 1, @"desktop", local, local);
    });
    dispatch_sync(send, ^{
      publishers = startContext(script, audiences, placement, send, send);
      // Trace copying only occurs in the parity run.
      if (trace) publishers[@"record"] = ^(int audience, NSString *text) {
        printf("%d\t%s\n", audience, text.UTF8String);
      };
    });
    double start = now(), cost = cpu(), since = start;
    for (int i = 1; i <= count; i++) {
      waitUntil(start + i * 20);
      if (pause && i % 50 == 25)
        dispatch_async(local, ^{ [NSThread sleepForTimeInterval:0.2]; });
      double sent = now();
      if (split) push(local, desktop, i, sent, localSlots);
      push(send, publishers, i, sent, sendSlots);
      if (trace || i == count || (!pause && i == 50)) {
        drain(send, publishers, i);
        if (split) drain(local, desktop, i);
        if (i == 50 && !trace && !pause) {
          since = now();
          cost = cpu();
        }
      }
    }
    double wall = now() - since, busy = cpu() - cost;
    task_vm_info_data_t loaded = memory();
    __block NSString *external, *localResult = @"[]";
    dispatch_sync(send, ^{ external = closeReaders(publishers); });
    if (split) dispatch_sync(local, ^{ localResult = closeReaders(desktop); });
    printf("{\"bootMs\":%.2f,\"wallMs\":%.2f,\"cpuMs\":%.2f,"
           "\"footprintMiB\":%.2f,\"rssMiB\":%.2f,\"peers\":%s,\"local\":%s}\n",
           start - boot, wall, busy, loaded.phys_footprint / 1048576.,
           loaded.resident_size / 1048576., external.UTF8String, localResult.UTF8String);
  }
  return 0;
}
