// Run with node scripts/testing/rhvideo-macos.mjs <generated MP4>
// Serve a synthetic 20s H264 clip from a localhost HTTP range fixture.
#import <AppKit/AppKit.h>
extern char *rhvideo_av_request(void *, const char *);
extern void rhvideo_av_stop(uint64_t);

static id run(NSView *v, NSString *op, NSDictionary *extra, NSString *url) {
    NSMutableDictionary *args = [@{@"key":@"fixture", @"revision":@1} mutableCopy];
    [args addEntriesFromDictionary:extra];
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:@{@"generation":@123,@"action":op,@"args":args,@"url":url} options:0 error:nil];
    char *answer = rhvideo_av_request((__bridge void *)v,[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding].UTF8String);
    assert(answer);
    id obj = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:answer length:strlen(answer)] options:0 error:nil];
    free(answer);
    assert(obj);
    return obj;
}
static void pump(double sec) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:sec]];
}
int main(int argc, char **argv) {
    @autoreleasepool {
        assert(argc == 2);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,640,360) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        w.alphaValue = 0; [w orderBack:nil];
        NSView *v = w.contentView;
        NSString *url = @(argv[1]);
        NSDictionary *open = run(v,@"open",@{@"paused":@NO,@"volume":@0,@"interactive":@YES},url);
        assert([open[@"opened"] boolValue]);
        run(v,@"bounds",@{@"items":@[@{@"key":@"fixture",@"revision":@1,@"width":@640,@"height":@360,@"viewportWidth":@640,@"visible":@YES}]},url);
        NSDictionary *s = nil;
        for (int i=0;i<150;i++) {
            pump(.1);
            s = [run(v,@"state",@{},url) firstObject][@"state"];
            if (i % 30 == 0) NSLog(@"Position %@, state %@",s[@"positionMs"],s[@"state"]);
            if ([s[@"positionMs"] intValue] > 100 && [s[@"renderedFrames"] intValue] > 0) break;
        }
        NSLog(@"First frame %@",s);
        assert([s[@"positionMs"] intValue]>100 && [s[@"renderedFrames"] intValue]>0);
        if (getenv("RHFILES_EXPECT_AUDIO")) assert([s[@"audioTrackEnabled"] boolValue]);
        if (getenv("RHFILES_EXPECT_NO_AUDIO")) assert(![s[@"clockRecoveryAttempted"] boolValue]);
        run(v,@"control",@{@"command":@"pause"},url);
        run(v,@"control",@{@"command":@"seek",@"value":@7000},url);
        for (int i=0;i<100;i++) {
            pump(.1);
            s = [run(v,@"state",@{},url) firstObject][@"state"];
            if ([s[@"pendingSeekMs"] isEqual:NSNull.null]) break;
        }
        NSLog(@"Paused seek %@",s);
        assert([s[@"state"] intValue]==4 && abs([s[@"positionMs"] intValue]-7000)<300);
        assert(![s[@"playbackActivity"] boolValue]);
        run(v,@"control",@{@"command":@"resume"},url);
        for(int i=0;i<35;i++){
            pump(.1);
            s = [run(v,@"state",@{},url) firstObject][@"state"];
            if ([s[@"positionMs"] intValue]>7450) break;
        }
        assert([s[@"positionMs"] intValue]>7450);
        if (getenv("RHFILES_EXPECT_AUDIO")) assert([s[@"audioTrackEnabled"] boolValue]);
        run(v,@"close",@{@"expectedInput":@999},url);
        assert([run(v,@"state",@{},url) count] == 1);
        rhvideo_av_stop(123); pump(.1);
        assert([run(v,@"state",@{},url) count] == 0);
        NSLog(@"PASS: AVPlayer frame, pause, seek, stale close, session retirement");
    }
    return 0;
}
