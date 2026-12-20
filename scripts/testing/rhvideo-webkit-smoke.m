// Compile with rhvideo_avplayer.m and the WebKit framework. Synthetic local
// fixtures only. Exercise the exact bundled engine adapter in WKWebView.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
extern char *rhvideo_av_request(void *, const char *);
extern void rhvideo_av_stop(uint64_t);
@interface Fixture : NSObject <WKScriptMessageHandlerWithReply>
@property(nonatomic,copy) NSString *url;
@property(nonatomic,weak) WKWebView *view;
@property(nonatomic) BOOL done;
@property(nonatomic) BOOL passed;
@end
@implementation Fixture
- (void)userContentController:(WKUserContentController*)controller didReceiveScriptMessage:(WKScriptMessage*)message replyHandler:(void (^)(id,NSString*))reply {
    NSDictionary *body = message.body;
    if (body[@"result"]) {
        self.done = YES; self.passed = [body[@"result"] isEqual:@"passed"];
        NSLog(@"RHVideo macOS %@",body); reply(@{},nil); return;
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"url":self.url,@"action":body[@"action"],@"args":body[@"args"],@"generation":@1} options:0 error:nil];
    char *data = rhvideo_av_request((__bridge void *)self.view,[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
    if (!data) { reply(nil,@"AVPlayer call failed"); return; }
    id object = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:data length:strlen(data)] options:0 error:nil];
    free(data);
    reply(object,nil);
}
@end
int main(int argc, char **argv) {
    @autoreleasepool {
        assert(argc==2);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        Fixture *fixture=Fixture.new; fixture.url=@(argv[1]);
        WKWebViewConfiguration *config=WKWebViewConfiguration.new;
        config.mediaTypesRequiringUserActionForPlayback=WKAudiovisualMediaTypeNone;
        config.websiteDataStore=WKWebsiteDataStore.nonPersistentDataStore;
        [config.userContentController addScriptMessageHandlerWithReply:fixture contentWorld:WKContentWorld.pageWorld name:@"media"];
        NSWindow *window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,640,360) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        WKWebView *view=[[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:config];
        fixture.view=view;
        [window.contentView addSubview:view]; window.alphaValue=0; [window orderBack:nil];
        NSString *script=[NSString stringWithContentsOfFile:@"host-media.js" encoding:NSUTF8StringEncoding error:nil]; assert(script);
        NSString *page=[NSString stringWithFormat:
            @"<body><video controls muted playsinline style='width:600px;height:330px'></video><script>"
            "const post=x=>window.webkit.messageHandlers.media.postMessage(x);"
            "window.onerror=(msg)=>post({result:'failed',msg});"
            "const RHVideoHost={storage:{getItem:()=> 'auto'},asset:x=>x,media:{preferNative:true,request:(action,args)=>post({action,args})}};window.RHVideoHost=RHVideoHost;"
            "window.RHVideo={ui:{register(){}}};"
            "</script><script>%@</script><script>"
            "const video=document.querySelector('video');video.muted=true;"
            "RHVideoNativeMedia.open(video,'%@');video.play();"
            "let seeking=false;const id=setInterval(()=>{const row=RHVideoNativeMedia.snapshot()[0];if(!row)return;"
            "if(!seeking&&video.currentTime>0.1){seeking=true;video.pause();video.currentTime=7;}"
            "if(seeking&&!video.seeking&&Math.abs(video.currentTime-7)<0.3&&video.paused){clearInterval(id);"
            "post({result:row.state.engine==='AVPlayer'&&!row.fallback?'passed':'failed',recovered:row.state.clockRecoveryAccepted,engine:row.state.engine,fallback:row.fallback,position:video.currentTime});}"
            "},100);setTimeout(()=>{post({result:'timeout',slots:JSON.stringify(RHVideoNativeMedia.snapshot())});},14000);</script>",script,fixture.url];
        [view loadHTMLString:page baseURL:[NSURL URLWithString:fixture.url]];
        for(int i=0;i<250 && !fixture.done;i++) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.1]];
        rhvideo_av_stop(1);
        return fixture.passed ? 0 : 1;
    }
}
