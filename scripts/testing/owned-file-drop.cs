// Opt-in interactive Windows release check. The source must be the exact
// isolated RHFiles instance launched by the test. The only drop target is
// this process, and only known files directly under the fixture are read.
// Compile with Framework64 csc /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class OwnedDrop : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window,uint kind);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent,IntPtr child);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int w,int h,uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int show);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput state);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr info);
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
    [StructLayout(LayoutKind.Sequential)] struct LastInput {public uint size,time;}
    readonly Process source;
    readonly IntPtr main;
    readonly string fixture;
    readonly string output;
    int enters, drops;
    string failure="";
    readonly bool reject;
    static void Check(bool valid,string text) { if(!valid)throw new InvalidOperationException(text); }
    static int Button {get{return SystemInformation.MouseButtonsSwapped?2:1;}}
    static bool Held {get{return GetAsyncKeyState(Button)<0;}}
    static bool Idle(){
        var ticks=new LastInput{size=8};
        return GetLastInputInfo(ref ticks)&&unchecked((uint)Environment.TickCount-ticks.time)>2200;
    }
    bool Source(){
        uint pid;
        GetWindowThreadProcessId(main,out pid);
        return !source.HasExited && pid==source.Id;
    }
    static bool Over(IntPtr w,Point point) {
        IntPtr hit=WindowFromPoint(point);
        return hit==w||GetAncestor(hit,2)==w||IsChild(w,hit);
    }
    OwnedDrop(string[] args){
        source=Process.GetProcessById(int.Parse(args[0]));
        Check(Path.GetFullPath(source.MainModule.FileName).Equals(Path.GetFullPath(args[1]),StringComparison.OrdinalIgnoreCase)
            && Path.GetFileName(args[1]).Equals("RHFiles.exe",StringComparison.OrdinalIgnoreCase),"Source identity");
        main=source.MainWindowHandle;
        Check(main!=IntPtr.Zero&&Source(),"Missing source HWND");
        fixture=Path.GetFullPath(args[2]);
        output=Path.GetFullPath(args[3]);
        Check(Path.GetFileName(fixture)=="external-source"&&Path.GetFileName(output)=="external-copy"
            &&Path.GetDirectoryName(fixture)==Path.GetDirectoryName(output)&&!Directory.Exists(output),"Fixture mismatch");
        reject=args[4]=="reject";
        Directory.CreateDirectory(output);
        AllowDrop=true;
        Text="RHFiles QA - isolated drop receiver";
        BackColor=Color.AliceBlue;
        FormBorderStyle=FormBorderStyle.None;
        StartPosition=FormStartPosition.Manual;
        var area=Screen.PrimaryScreen.WorkingArea;
        int right=area.Right,bottom=area.Bottom;
        area.Width=Math.Min(area.Width,Math.Max(1240,(int)(area.Width*.72)));
        area.Height=Math.Min(area.Height,Math.Max(760,(int)(area.Height*.75)));
        area.Offset(right-area.Right,bottom-area.Bottom);
        int width=Math.Min(470,area.Width/5);
        Check(width>175,"Desktop too narrow");
        ShowWindow(main,9);
        TopMost=true;
        Check(SetWindowPos(main,IntPtr.Zero,area.Left,area.Top,area.Width-width,area.Height,0x0050),"Position source");
        Rect r;
        Check(GetWindowRect(main,out r)&&r.right<=area.Right-150,"No receiver space");
        Bounds=Rectangle.FromLTRB(r.right,area.Top,area.Right,area.Bottom);
        DragEnter+=(s,e)=>{
            enters++;
            Console.WriteLine("ENTER FileDrop="+e.Data.GetDataPresent(DataFormats.FileDrop)+" Allowed="+e.AllowedEffect);
            e.Effect=Effect(e);
        };
        DragOver+=(s,e)=>e.Effect=Effect(e);
        DragDrop+=Receive;
        Shown+=(s,e)=>{
            IntPtr target=Handle;
            Console.WriteLine("READY");
            var worker=new Thread(()=>Drive(target));
            worker.IsBackground=true;
            worker.Start();
        };
    }
    DragDropEffects Effect(DragEventArgs e){
        return !reject && e.Data.GetDataPresent(DataFormats.FileDrop) ?
            e.AllowedEffect&DragDropEffects.Copy : DragDropEffects.None;
    }
    void Receive(object sender,DragEventArgs e){
        try{
            Check(e.AllowedEffect==DragDropEffects.Copy&&Effect(e)==DragDropEffects.Copy,"Unexpected operation");
            string[] paths=(string[])e.Data.GetData(DataFormats.FileDrop);
            Check(paths!=null&&paths.Length>0,"No file objects");
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var item in paths){
                string path=Path.GetFullPath(item),name=Path.GetFileName(path);
                Check(String.Equals(Path.GetDirectoryName(path),fixture,StringComparison.OrdinalIgnoreCase)
                    &&seen.Add(name)&& (name=="A 资料"||name=="B 文件.txt"||name=="C.txt"),"Unexpected source");
                Check((File.GetAttributes(path)&FileAttributes.ReparsePoint)==0,"Not a fixture");
                string dest=Path.Combine(output,name);
                if(name=="A 资料"){
                    Directory.CreateDirectory(dest);
                    string file=Path.Combine(path,"child.txt");
                    Check((File.GetAttributes(file)&FileAttributes.ReparsePoint)==0,"Not a fixture file");
                    File.Copy(file,Path.Combine(dest,"child.txt"));
                }else File.Copy(path,dest);
            }
            drops++;
            Console.WriteLine("DROP paths="+paths.Length);
            e.Effect=DragDropEffects.Copy;
        }catch(Exception error){failure=error.Message;e.Effect=DragDropEffects.None;}
    }
    static bool Near(Point a,Point b){return Math.Abs(a.X-b.X)<3&&Math.Abs(a.Y-b.Y)<3;}
    static void MoveTo(Point p){
        var r=SystemInformation.VirtualScreen;
        uint x=(uint)(((long)(p.X-r.Left)*65535)/(r.Width-1));
        uint y=(uint)(((long)(p.Y-r.Top)*65535)/(r.Height-1));
        mouse_event(0xc001,x,y,0,UIntPtr.Zero);
        for(int n=0;n<25&&!Near(Cursor.Position,p);n++)Thread.Sleep(5);
    }
    void Drive(IntPtr target){
        bool down=false,restore=false;
        Point old=Cursor.Position,previous=old;
        try{
            string[] coords=Console.ReadLine().Split(' ');
            var start=new Point(int.Parse(coords[0]),int.Parse(coords[1]));
            Rect client=new Rect(),receiver=new Rect();
            Check(Source()&&GetClientRect(main,out client)&&start.X>0&&start.Y>0&&start.X<client.right&&start.Y<client.bottom,"Point outside source");
            Check(ClientToScreen(main,ref start),"Coordinate lookup");
            Check(GetWindowRect(target,out receiver),"Receiver geometry");
            var end=new Point((receiver.left+receiver.right)/2,start.Y);
            Check(Idle()&&!Held&&Near(old,Cursor.Position),"Busy session");
            // Activate the empty receiver only if it is the actual hit. A
            // background process cannot raise the source on some desktops.
            if(!Over(main,start)&&Over(target,end)&&GetForegroundWindow()!=target){
                MoveTo(end);previous=end;restore=true;
                Thread.Sleep(60);
                Check(Near(Cursor.Position,end)&&Over(target,end)&&!Held,"Receiver obscured");
                mouse_event(Button==1?2u:8u,0,0,0,UIntPtr.Zero);
                mouse_event(Button==1?4u:16u,0,0,0,UIntPtr.Zero);
                Thread.Sleep(180);
                Check(GetForegroundWindow()==target&&!Held&&Near(Cursor.Position,end),"Receiver inactive");
            }
            Invoke((Action)(()=>{
                SetForegroundWindow(main);
                Check(SetWindowPos(main,IntPtr.Zero,0,0,0,0,0x13),"Position source for drag");
            }));
            Thread.Sleep(200);
            Check(Over(main,start),"Covered source");
            Check(Over(target,end),"Covered target");
            Check(Near(previous,Cursor.Position)&&!Held,"Busy session");
            for(int i=0;i<=32;i++){
                var pos=new Point(start.X+(end.X-start.X)*i/32,start.Y);
                Check(Source()&&Near(Cursor.Position,previous),"External pointer motion, abort");
                Check(Over(main,pos)||Over(target,pos),"Unexpected window in drag path");
                if(i>0)Check(GetForegroundWindow()==main&&Held,"Source lost focus or primary button");
                MoveTo(pos); previous=pos;restore=true;
                Thread.Sleep(24);
                if(i==0){
                    Console.WriteLine("press at "+start+" actual "+Cursor.Position+" covered="+!Over(main,start)+" held="+Held);
                    Check(!Held&&Over(main,start)&&Near(Cursor.Position,start),"Invalid press");
                    mouse_event(Button==1?2u:8u,0,0,0,UIntPtr.Zero);down=true;
                    Thread.Sleep(140);
                }
                if(i==32)Thread.Sleep(520);
            }
            Check(Over(target,end)&&Near(Cursor.Position,end),"Receiver no longer owned");
        }catch(Exception error){failure=error.Message;}
        finally{
            if(down&&Held)mouse_event(Button==1?4u:16u,0,0,0,UIntPtr.Zero);
            Thread.Sleep(550);
            if(restore&&Near(Cursor.Position,previous)&&!Held)MoveTo(old);
            BeginInvoke((Action)Close);
        }
    }
    [STAThread] static int Main(string[] args){
        try{
            Check(Environment.GetEnvironmentVariable("RHFILES_EXTERNAL_DRAG_QA")=="1","Interactive testing must be explicit");
            Check(SetProcessDpiAwarenessContext(new IntPtr(-4)),"Physical coordinates required");
            using(var window=new OwnedDrop(args)){
                Application.Run(window);
                Console.WriteLine("RESULT enters="+window.enters+" drops="+window.drops+" error="+window.failure);
                return window.failure!=""?2:window.enters==1&&window.drops==(window.reject?0:1)?0:3;
            }
        }catch(Exception e){Console.WriteLine("ERROR "+e.Message);return 2;}
    }
}
