// Disposable, synthetic windows only. Compiled alongside the actual helper source.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
internal static class SplashTests
{
    static readonly BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static object Invoke(object form, string name, params object[] args)
    { return form.GetType().GetMethod(name, Private).Invoke(form,args); }
    static Process Spawn(string file, string args)
    { return Process.Start(new ProcessStartInfo(file,args){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(file)}); }
    static void Stop(Process p) { if(p==null)return; try { if(!p.HasExited)p.Kill();p.WaitForExit(5000); }finally{p.Dispose();} }
    static void Wait(Func<bool> condition, string message)
    { var timer=Stopwatch.StartNew();while(timer.ElapsedMilliseconds<10000){Application.DoEvents();if(condition())return;Thread.Sleep(40);}throw new Exception(message); }
    [STAThread] static int Main(string[] args)
    {
        if(args.Length>0 && args[0]=="--window")
        { Application.Run(new Form {Text="RHFiles synthetic splash test",Width=300,Height=100});return 0; }
        if(args.Length>0 && args[0]=="--hidden")
        {
            using(var ready=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\RHFiles.MainReady."+Process.GetCurrentProcess().Id))
                Thread.Sleep(15000);
            return 0;
        }
        if(args.Length>0 && args[0]=="--exit") {Thread.Sleep(1500);return 7;}
        if(args.Length>0 && args[0]=="--stalled")
        {
            using(var form=new RHFilesSplashForm(new SplashConfig {
                FromVersion="1",ToVersion="2",WaitPid=int.Parse(args[1]),RestartKey=args[2]
            }))
            {
                form.Show();Application.DoEvents();
                // This process never pumps a close message or a probe timer.
                File.WriteAllText(args[3],"stalled");
                Thread.Sleep(15000);
            }
            return 9;
        }
        if(args.Length>0 && args[0]=="--pipe-test")
        {
            bool passed=false;var timer=new System.Windows.Forms.Timer{Interval=100};var watch=Stopwatch.StartNew();
            using(var form=new RHFilesSplashForm(new SplashConfig {Controlled=true,Phase="downloading",Language="zh"}))
            {
                timer.Tick+=(sender,e)=>{var message=form.GetType().GetField("failure",Private).GetValue(form) as string;
                    if(message!=null||watch.ElapsedMilliseconds>5000){passed=message!=null&&message.Contains("中文错误");form.Close();}};
                timer.Start();Application.Run(form);timer.Dispose();
            }
            return passed?0:1;
        }
        try
        {
            Application.EnableVisualStyles();
            var parsed=SplashConfig.Parse(new[]{"--timeout-ms","0","--language","en","--mode","portable"});
            Check(parsed.TimeoutMs==1000&&parsed.Language=="en"&&parsed.Mode=="portable","Configuration bounds");
            string home=Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string root=Directory.GetParent(home).FullName;
            string me=Assembly.GetExecutingAssembly().Location;
            string other=Path.Combine(root,"other installation");Directory.CreateDirectory(other);
            string wrong=Path.Combine(other,Path.GetFileName(me));File.Copy(me,wrong,true);
            Process wrongProcess=null,rightProcess=null,updateProcess=null;
            try
            {
                string directKey=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
                string pipeName=@"Local\RHFiles.RestartReady."+directKey;
                int pid=Process.GetCurrentProcess().Id;
                using(var form=new RHFilesSplashForm(new SplashConfig {FromVersion="1",ToVersion="2",WaitPid=pid,Phase="downloading",RestartKey=directKey}))
                {
                    form.Show();Application.DoEvents();
                    using(var signal=EventWaitHandle.OpenExisting(pipeName))
                    {
                        signal.Set();Thread.Sleep(200);Application.DoEvents();
                        Check(form.Visible,"Never interrupt a download on a readiness event");
                        Invoke(form,"Fail","Installer error");
                        form.GetType().GetField("applying",Private).SetValue(form,true);
                        signal.Set();Thread.Sleep(200);Application.DoEvents();
                        Check(form.Visible,"A readiness event cannot erase the installer error");
                    }
                    form.Close();
                }
                string key=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
                string marker=Path.Combine(root,"blocked-ready");
                rightProcess=Spawn(me,"--stalled "+pid+" "+key+" \""+marker+"\"");
                Wait(()=>File.Exists(marker),"Blocked message loop fixture failed to start");
                using(var signal=EventWaitHandle.OpenExisting(@"Local\RHFiles.RestartReady."+key))signal.Set();
                Check(rightProcess.WaitForExit(8000)&&rightProcess.ExitCode==0,"Confirmed restart must retire a blocked helper");
                rightProcess.Dispose();rightProcess=null;
                Console.WriteLine("PASS: direct restart signal, download and failure isolation, blocked window shutdown");
                wrongProcess=Spawn(wrong,"--window");
                Wait(()=>{wrongProcess.Refresh();return wrongProcess.MainWindowHandle!=IntPtr.Zero;},"Wrong fixture window missing");
                using(var form=new RHFilesSplashForm(new SplashConfig {RootDir=root,MainExe=Path.GetFileName(me),Language="en",ReadyFile=Path.Combine(root,"ready")}))
                {
                    form.Show();Application.DoEvents();
                    Check(File.ReadAllText(Path.Combine(root,"ready"))=="ready","Readiness handshake");
                    Check((IntPtr)Invoke(form,"FindNewMainWindow")==IntPtr.Zero,"Must ignore other installations and existing process");
                    rightProcess=Spawn(me,"--window");
                    Wait(()=>(IntPtr)Invoke(form,"FindNewMainWindow")!=IntPtr.Zero,"Must find the new window from this installation");
                    form.Close();
                }
                Stop(rightProcess);rightProcess=null;
                Stop(wrongProcess);wrongProcess=null;
                using(var form=new RHFilesSplashForm(new SplashConfig {RootDir=root,MainExe=Path.GetFileName(me),Language="en"}))
                {
                    form.Show();Application.DoEvents();
                    wrongProcess=Spawn(wrong,"--hidden");
                    Wait(()=>(bool)typeof(RHFilesSplashForm).GetMethod("MainSignaled",BindingFlags.Static|BindingFlags.NonPublic).Invoke(null,new object[]{wrongProcess.Id}),"Other installation did not signal");
                    Invoke(form,"ProbeUpdate");
                    Check(form.Visible,"An unrelated tray instance must not close this helper");
                    rightProcess=Spawn(me,"--hidden");
                    Wait(()=>!form.Visible,"Tray startup from this installation must close the helper without a visible HWND");
                    Check(rightProcess.MainWindowHandle==IntPtr.Zero,"The fixture must have no visible main window");
                }
                Stop(rightProcess);rightProcess=null;
                using(var pipe=Process.Start(new ProcessStartInfo(me,"--pipe-test"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true}))
                {
                    byte[] message=System.Text.Encoding.UTF8.GetBytes("{\"phase\":\"failed\",\"message\":\"中文错误\"}\n");
                    pipe.StandardInput.BaseStream.Write(message,0,message.Length);pipe.StandardInput.BaseStream.Flush();
                    if(!pipe.WaitForExit(10000)){pipe.Kill();throw new Exception("Progress pipe timed out");}
                    Check(pipe.ExitCode==0,"Real redirected progress pipe preserves UTF-8 Chinese errors");
                }
                using(var form=new RHFilesSplashForm(new SplashConfig {RootDir=root,WaitPid=Process.GetCurrentProcess().Id,Phase="downloading",Language="en",LogoPath=args.Length>0?args[0]:"",FromVersion="0.1.99",ToVersion="0.1.100"}))
                {
                    form.Show();Application.DoEvents();
                    Invoke(form,"ApplyProgress",new System.Collections.Generic.Dictionary<string,object> {
                        {"phase","downloading"},{"percentage",43},{"downloadedBytes",45088768},{"totalBytes",104857600},{"speed",20971520}
                    });
                    Check(form.Text.Contains("43%"),"Taskbar title includes real download percentage");
                    Check(((string)Invoke(form,"StageLabel")).Contains("Downloading"),"Download is not mislabeled as closing the app");
                    for(int i=0;i<80;i++)Invoke(form,"OnAnimateTick",new object[]{null,EventArgs.Empty});
                    Invoke(form,"SaveSnapshot",Path.Combine(root,"download-en.png"));
                    Invoke(form,"ApplyProgress",new System.Collections.Generic.Dictionary<string,object>{{"phase","verifying"}});
                    Check(((string)Invoke(form,"StageLabel")).Contains("Verifying"),"Hash verification is explicit");
                    Invoke(form,"ApplyProgress",new System.Collections.Generic.Dictionary<string,object>{{"phase","ready"}});
                    Check(((string)Invoke(form,"StageLabel")).Contains("ready"),"Ready follows verification");
                    Invoke(form,"ApplyProgress",new System.Collections.Generic.Dictionary<string,object>{{"phase","applying"}});
                    Check(form.GetType().GetField("transferPhase",Private).GetValue(form).Equals("applying"),"Reuse this same window for installation");form.Close();
                }
                string update=Path.Combine(root,"Update.exe");File.Copy(me,update,true);
                using(var form=new RHFilesSplashForm(new SplashConfig {RootDir=root,MainExe=Path.GetFileName(me),Language="en"}))
                {
                    form.Show();Application.DoEvents();updateProcess=Spawn(update,"--exit");
                    Invoke(form,"ObserveUpdater");
                    Check(form.GetType().GetField("updater",Private).GetValue(form)!=null,"Track this installation's updater");
                    updateProcess.WaitForExit();Invoke(form,"OnProbeTick",new object[]{null,EventArgs.Empty});
                    Check(((string)form.GetType().GetField("failure",Private).GetValue(form)).Contains("7"),"Nonzero exit must be a visible failure, not success");
                    Check(form.Visible,"Failure remains visible until dismissed");form.Close();
                }
                foreach(string theme in new[]{"light","dark","sand","mist","forest","slate"})
                {
                    foreach(string lang in new[]{"zh","en"})
                    using(var form=new RHFilesSplashForm(new SplashConfig {Theme=theme,Language=lang,FromVersion="0.1.98",ToVersion="0.1.99",DemoMs=1000,LogoPath=args.Length>0?args[0]:""}))
                    { form.Show();Application.DoEvents();Invoke(form,"SaveSnapshot",Path.Combine(root,theme+"-"+lang+".png"));form.Close(); }
                }
                using(var form=new RHFilesSplashForm(new SplashConfig {Theme="dark",CustomBg="#123456",CustomText="#ffffff",CustomAccent="#ff9500",Language="en",TimeoutMs=1000}))
                {
                    form.Show();Application.DoEvents();Thread.Sleep(1100);Invoke(form,"OnProbeTick",new object[]{null,EventArgs.Empty});
                    Check(form.Visible && form.GetType().GetField("failure",Private).GetValue(form)!=null,"Timeout remains explicit and is not treated as success");
                    Check(((System.Windows.Forms.Timer)form.GetType().GetField("probeTimer",Private).GetValue(form)).Enabled,"Failure must not stop its dismissal timer");
                    form.GetType().GetField("failureDeadline",Private).SetValue(form,0L);
                    Invoke(form,"ProbeUpdate");
                    Check(!form.Visible,"Unattended error must dismiss without closing the main process");
                }
                Console.WriteLine("PASS: ready handshake, exact installation/new-process matching, hidden startup, unrelated ready signal, updater failure, bounded timeout, 12 theme/locale renders");
            }
            finally {Stop(wrongProcess);Stop(rightProcess);Stop(updateProcess);}
            return 0;
        }
        catch(Exception ex) {Console.Error.WriteLine(ex);return 1;}
    }
}
