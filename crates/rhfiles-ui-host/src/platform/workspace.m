#import <AppKit/AppKit.h>
#import <QuartzCore/CAMetalLayer.h>

// The input broker underneath owns drag destinations, keyboard focus and IME.
// A separate layer avoids changing WKWebView's own backing layer or its lifetime.
@interface RHFilesWorkspaceView : NSView
@end
@implementation RHFilesWorkspaceView
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)acceptsFirstResponder { return NO; }
- (CALayer *)makeBackingLayer { return [CAMetalLayer layer]; }
- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    self.layer.contentsScale = self.window.backingScaleFactor ?: 1.;
}
@end

void *rhfiles_workspace_create(void *window,void **outLayer){
    NSWindow *parent=(__bridge NSWindow *)window;
    NSView *content=parent.contentView;
    if(!content || !outLayer || ![NSThread isMainThread])return NULL;
    RHFilesWorkspaceView *view=[[RHFilesWorkspaceView alloc] initWithFrame:content.bounds];
    view.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
    view.wantsLayer=YES;
    view.hidden=YES;
    [content addSubview:view positioned:NSWindowAbove relativeTo:nil];
    view.layer.contentsScale=parent.backingScaleFactor;
    *outLayer=(__bridge void *)view.layer;
    return (__bridge_retained void *)view;
}
void rhfiles_workspace_visible(void *target, bool visible){
    NSView *view=(__bridge NSView *)target;
    view.frame=view.superview.bounds;
    view.hidden=!visible;
}
void rhfiles_workspace_release(void *target){
    NSView *view=(__bridge_transfer NSView *)target;
    dispatch_async(dispatch_get_main_queue(), ^{ [view removeFromSuperview]; });
}
