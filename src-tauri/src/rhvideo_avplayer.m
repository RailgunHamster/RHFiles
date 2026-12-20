// A presentation surface only. Navigation, controls and queues live in RHVideo.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <QuartzCore/QuartzCore.h>
#import <IOKit/pwr_mgt/IOPMLib.h>

@interface RHVideoPlane : NSView
@property(nonatomic,strong) AVPlayer *player;
@property(nonatomic,strong) AVPlayerLayer *video;
@property(nonatomic,copy) NSString *key;
@property(nonatomic,strong) NSNumber *generation, *revision, *input, *pending;
@property(nonatomic) BOOL paused, ended;
@property(nonatomic) float speed;
@property(nonatomic) NSUInteger seekID;
@property(nonatomic) BOOL recoveryAllowed, recoveryAttempted, recoveryAccepted, audioSelected;
@property(nonatomic) double clockPosition, stillSince;
@property(nonatomic) IOPMAssertionID playbackAssertion;
@end
static NSMutableDictionary<NSString *,RHVideoPlane *> *planes;
static uint64_t nextInput;
static double number(id n, double fallback) {
    return [n isKindOfClass:NSNumber.class] && isfinite([n doubleValue]) ? [n doubleValue] : fallback;
}
static double ms(CMTime t) { return CMTIME_IS_NUMERIC(t) ? MAX(0., CMTimeGetSeconds(t) * 1000.) : 0; }
@implementation RHVideoPlane
- (NSView *)hitTest:(NSPoint)p { return nil; }
- (void)releasePlaybackActivity {
    self.stillSince = 0;
    if (self.playbackAssertion != kIOPMNullAssertionID) {
        IOPMAssertionRelease(self.playbackAssertion);
        self.playbackAssertion = kIOPMNullAssertionID;
    }
}
- (void)finish:(NSNotification *)note {
    self.ended = YES; self.paused = YES;
    [self releasePlaybackActivity];
}
- (void)retire {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [self releasePlaybackActivity];
    [self.player pause];
    [self.player replaceCurrentItemWithPlayerItem:nil];
    self.video.player = nil;
    [self removeFromSuperview];
    [planes removeObjectForKey:self.key];
}
- (void)windowClosed:(NSNotification *)note { [self retire]; }
- (void)seek:(double)seconds {
    self.stillSince = 0;
    self.ended = NO;
    self.pending = @(seconds * 1000.);
    NSUInteger seek = ++self.seekID;
    __weak RHVideoPlane *weakSelf = self;
    [self.player seekToTime:CMTimeMakeWithSeconds(seconds,600)
           toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL finished) {
        (void)finished;
        dispatch_async(dispatch_get_main_queue(), ^{
            RHVideoPlane *plane = weakSelf;
            if (plane && plane.seekID == seek) plane.pending = nil;
        });
    }];
}
// On a network wake CoreAudio can report running but supply no output clock.
// AVPlayer then displays one frame even with the whole asset buffered. Request
// a short interactive playback opportunity once, without changing the audio
// route, detaching the audio track or replaying the open/seek commands.
- (void)checkStartupClock:(AVPlayerItem *)item position:(double)position {
    if (!self.recoveryAllowed || self.recoveryAttempted) return;
    if (self.paused || self.pending || self.ended || self.window.isMiniaturized ||
        !self.window.isVisible || !self.video.readyForDisplay ||
        item.status != AVPlayerItemStatusReadyToPlay || item.playbackBufferEmpty ||
        !item.playbackLikelyToKeepUp || self.player.rate <= 0 ||
        fabs(position - self.clockPosition) > 1.0) {
        self.stillSince = 0;
        self.clockPosition = position;
        return;
    }
    double now = CACurrentMediaTime();
    if (self.stillSince == 0) { self.stillSince = now; return; }
    if (now - self.stillSince < 0.8) return;
    if (!self.audioSelected) return;
    self.recoveryAttempted = YES;
    IOPMAssertionID activity = kIOPMNullAssertionID;
    if (IOPMAssertionDeclareUserActivity(CFSTR("RHFiles media playback"), kIOPMUserActiveRemote,
                                         &activity) != kIOReturnSuccess) return;
    self.recoveryAccepted = YES;
    self.playbackAssertion = activity;
    __weak RHVideoPlane *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [weakSelf releasePlaybackActivity];
    });
}
- (NSDictionary *)status {
    AVPlayerItem *item = self.player.currentItem;
    double position = ms(self.player.currentTime);
    if (item.status == AVPlayerItemStatusReadyToPlay) {
        self.audioSelected = NO;
        for (AVPlayerItemTrack *track in item.tracks) {
            if (track.enabled && [track.assetTrack.mediaType isEqual:AVMediaTypeAudio]) {
                self.audioSelected = YES;
                break;
            }
        }
    }
    [self checkStartupClock:item position:position];
    BOOL failed = item.status == AVPlayerItemStatusFailed || self.player.status == AVPlayerStatusFailed;
    int state = failed ? 7 : self.ended ? 6 : self.paused ? 4 : self.player.timeControlStatus == AVPlayerTimeControlStatusPlaying ? 3 : 2;
    return @{@"engine":@"AVPlayer", @"nativeSurface":@YES, @"opened":@YES, @"inputId":self.input,
             @"state":@(state), @"durationMs":@(ms(item.duration)), @"positionMs":@(position),
             @"clockRecoveryAttempted":@(self.recoveryAttempted), @"clockRecoveryAccepted":@(self.recoveryAccepted),
             @"audioTrackEnabled":@(self.audioSelected),
             @"playbackActivity":@(self.playbackAssertion != kIOPMNullAssertionID),
             @"pendingSeekMs":self.pending ?: NSNull.null, @"renderedFrames":@(self.video.readyForDisplay ? 1 : 0),
             @"videoWidth":@(item.presentationSize.width), @"videoHeight":@(item.presentationSize.height)};
}
- (BOOL)matches:(NSDictionary *)args session:(NSNumber *)generation {
    id expected = args[@"expectedInput"];
    return [self.generation isEqual:generation] && [self.revision isEqual:args[@"revision"]]
        && (!expected || expected == NSNull.null || [self.input isEqual:expected]);
}
@end

void rhvideo_av_stop(uint64_t generation) {
    dispatch_async(dispatch_get_main_queue(), ^{
        for (RHVideoPlane *plane in planes.allValues)
            if (plane.generation.unsignedLongLongValue == generation) [plane retire];
    });
}

static id request(NSView *view, NSDictionary *body) {
    if (!planes) planes = NSMutableDictionary.new;
    NSString *action = body[@"action"];
    NSDictionary *args = body[@"args"];
    NSNumber *gen = body[@"generation"];
    if ([action isEqual:@"state"]) {
        NSMutableArray *rows = NSMutableArray.new;
        for (RHVideoPlane *p in planes.allValues) {
            if (p.superview == view && [p.generation isEqual:gen])
                [rows addObject:@{@"key":p.key, @"revision":p.revision, @"state":[p status]}];
        }
        return rows;
    }
    if ([action isEqual:@"bounds"]) {
        [CATransaction begin]; [CATransaction setDisableActions:YES];
        for (NSDictionary *row in args[@"items"]) {
            RHVideoPlane *p = planes[row[@"key"]];
            if (p.superview != view || ![p matches:row session:gen]) continue;
            CGFloat scale = view.bounds.size.width / MAX(1.,number(row[@"viewportWidth"],1));
            CGFloat w = MAX(1.,number(row[@"width"],1)*scale), h = MAX(1.,number(row[@"height"],1)*scale);
            CGFloat x = number(row[@"x"],0)*scale, y = number(row[@"y"],0)*scale;
            p.frame = NSMakeRect(x,view.isFlipped ? y : view.bounds.size.height-y-h,w,h);
            BOOL rotated = number(row[@"rotation"],0) == 90;
            p.video.bounds = CGRectMake(0,0,rotated?h:w,rotated?w:h);
            p.video.position = CGPointMake(w/2,h/2);
            p.video.transform = CATransform3DMakeRotation(rotated ? -M_PI_2 : 0,0,0,1);
            p.alphaValue = MIN(1.,MAX(0.,number(row[@"opacity"],1)));
            p.hidden = !number(row[@"visible"],0);
        }
        [CATransaction commit];
        return @{@"updated":@YES};
    }
    NSString *key = args[@"key"];
    RHVideoPlane *p = planes[key];
    if ([action isEqual:@"open"]) {
        if (p || planes.count >= 32 || !view.window) return @{@"error":@"播放窗口不可用"};
        NSURL *url = [NSURL URLWithString:body[@"url"]];
        if (![url.host isEqual:@"127.0.0.1"]) return @{@"error":@"不允许外部媒体地址"};
        p = [[RHVideoPlane alloc] initWithFrame:NSMakeRect(0,0,1,1)];
        p.key = key; p.generation = gen; p.revision = args[@"revision"]; p.input = @(++nextInput);
        p.hidden = YES; p.wantsLayer = YES;
        p.recoveryAllowed = number(args[@"interactive"],0) != 0;
        p.player = [AVPlayer playerWithURL:url];
        p.player.volume = MIN(1.,MAX(0.,number(args[@"volume"],100)/100.));
        p.speed = MIN(4.,MAX(.25,number(args[@"rate"],1)));
        p.video = [AVPlayerLayer playerLayerWithPlayer:p.player];
        p.video.videoGravity = AVLayerVideoGravityResizeAspect;
        p.video.anchorPoint = CGPointMake(.5,.5);
        [p.layer addSublayer:p.video];
        [view addSubview:p];
        planes[key] = p;
        [NSNotificationCenter.defaultCenter addObserver:p selector:@selector(windowClosed:) name:NSWindowWillCloseNotification object:view.window];
        [NSNotificationCenter.defaultCenter addObserver:p selector:@selector(finish:) name:AVPlayerItemDidPlayToEndTimeNotification object:p.player.currentItem];
        double seconds = number(args[@"seconds"],0);
        p.paused = number(args[@"paused"],1);
        if (!p.paused && seconds > 0) [p seek:seconds];
        if (!p.paused) p.player.rate = p.speed;
        else [p seek:MAX(0.,seconds)];
        return [p status];
    }
    if (p.superview != view || ![p matches:args session:gen]) return @{@"opened":@NO};
    if ([action isEqual:@"close"]) { [p retire]; return @{@"closed":@YES}; }
    NSString *cmd = args[@"command"];
    double value = number(args[@"value"],0);
    if ([cmd isEqual:@"pause"]) { p.paused = YES; [p releasePlaybackActivity]; [p.player pause]; }
    else if ([cmd isEqual:@"resume"]) { if (p.ended) [p seek:0]; p.paused = NO; p.player.rate = p.speed; }
    else if ([cmd isEqual:@"seek"]) [p seek:MAX(0.,value/1000.)];
    else if ([cmd isEqual:@"rate"]) { p.speed = MIN(4.,MAX(.25,value)); if (!p.paused) p.player.rate = p.speed; }
    else if ([cmd isEqual:@"volume"]) p.player.volume = MIN(1.,MAX(0.,value/100.));
    else return @{@"error":@"未知播放操作"};
    return [p status];
}
char *rhvideo_av_request(void *webview, const char *json) {
    @autoreleasepool {
        if (!NSThread.isMainThread || !webview || !json) return NULL;
        NSData *data = [NSData dataWithBytes:json length:strlen(json)];
        NSDictionary *body = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (!body) return NULL;
        id answer = request((__bridge NSView *)webview,body);
        NSData *out = [NSJSONSerialization dataWithJSONObject:answer options:0 error:nil];
        return out ? strdup([[NSString alloc] initWithData:out encoding:NSUTF8StringEncoding].UTF8String) : NULL;
    }
}
