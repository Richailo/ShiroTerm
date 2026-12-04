using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// No clipboard, key injection, logging of values, or elevation. This helper
// is started by the desktop client and only accepts a password on stdin
// after recognizing one exact login form in its newly launched process.
internal static class SecureWinBox {
    private sealed class Form {
        public AutomationElement Window, Host, User, Password, Connect, Keep;
        public ValuePattern HostValue, UserValue, PasswordValue;
        public InvokePattern Invoke;
    }
    private static bool SameProcess(AutomationElement e, int pid) {
        return e.Current.ProcessId == pid && e.Current.IsEnabled && !e.Current.IsOffscreen;
    }
    private static string Label(AutomationElement e) {
        string name = e.Current.Name ?? "";
        AutomationElement labeled = e.Current.LabeledBy;
        if (labeled != null && !String.IsNullOrWhiteSpace(labeled.Current.Name)) name = labeled.Current.Name;
        return name.Trim().TrimEnd(':');
    }
    private static bool Exact(string s, params string[] labels) {
        foreach(string label in labels)
            if (String.Equals(s,label,StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }
    private static bool IsRememberLabel(string label) {
        return Exact(label,"Keep Password","Remember Password");
    }
    private static bool Value(AutomationElement e,out ValuePattern result) {
        object pattern;
        result=null;
        if(!e.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))return false;
        result=pattern as ValuePattern;
        return result!=null;
    }
    private static Form Locate(int pid,string host,string user,out string reason) {
        reason="window-not-ready";
        var roots=AutomationElement.RootElement.FindAll(TreeScope.Children,
            new PropertyCondition(AutomationElement.ProcessIdProperty,pid));
        Form found=null;
        foreach(AutomationElement window in roots) {
            if(!SameProcess(window,pid))continue;
            var elements=window.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ProcessIdProperty,pid));
            var hosts=new List<AutomationElement>();var users=new List<AutomationElement>();
            var passwords=new List<AutomationElement>();var buttons=new List<AutomationElement>();
            var keep=new List<AutomationElement>();
            foreach(AutomationElement e in elements) {
                if(!SameProcess(e,pid))continue;
                ControlType type=e.Current.ControlType;
                if(e.Current.IsPassword) {
                    if(type==ControlType.Edit && Exact(Label(e),"Password"))passwords.Add(e);
                    else {reason="unexpected-password-field";return null;}
                    continue;
                }
                if(type==ControlType.Edit || type==ControlType.ComboBox) {
                    if(e.Current.IsPassword)continue;
                    string label=Label(e);
                    if(Exact(label,"Connect To","Connect to"))hosts.Add(e);
                    if(Exact(label,"Login","Username","User"))users.Add(e);
                } else if(type==ControlType.Button && Exact(Label(e),"Connect"))buttons.Add(e);
                else if(type==ControlType.CheckBox && IsRememberLabel(Label(e)))keep.Add(e);
            }
            // No fallback based on coordinates, focus, or global keyboard input.
            if(passwords.Count!=1){reason="masked-field-not-unique";continue;}
            if(keep.Count!=1){reason="remember-control-not-unique";continue;}
            if(buttons.Count!=1){reason="connect-control-not-unique";continue;}
            if(hosts.Count!=1||users.Count!=1){reason="identity-fields-not-unique";continue;}
            ValuePattern hv,uv,pv;object invoke,toggle;
            if(!Value(hosts[0],out hv)||!Value(users[0],out uv)||!Value(passwords[0],out pv)||
               pv.Current.IsReadOnly||!buttons[0].TryGetCurrentPattern(InvokePattern.Pattern,out invoke)||
               !keep[0].TryGetCurrentPattern(TogglePattern.Pattern,out toggle)){reason="unsupported-control-pattern";continue;}
            if(((TogglePattern)toggle).Current.ToggleState!=ToggleState.Off){reason="remember-password-enabled";continue;}
            if(!String.Equals(hv.Current.Value,host,StringComparison.OrdinalIgnoreCase)||
               !String.Equals(uv.Current.Value,user,StringComparison.Ordinal)){reason="connection-identity-mismatch";continue;}
            if(found!=null){reason="multiple-login-forms";return null;}
            found=new Form{Window=window,Host=hosts[0],User=users[0],Password=passwords[0],Connect=buttons[0],Keep=keep[0],
              HostValue=hv,UserValue=uv,PasswordValue=pv,Invoke=(InvokePattern)invoke};
        }
        if(found!=null)reason="ready";
        return found;
    }
    private static bool Identity(Process process,string expected,long startTicks) {
        return !process.HasExited && process.SessionId==Process.GetCurrentProcess().SessionId &&
            process.StartTime.ToUniversalTime().Ticks>=startTicks &&
            process.StartTime.ToUniversalTime().Ticks<=DateTime.UtcNow.Ticks &&
            String.Equals(Path.GetFullPath(process.MainModule.FileName),Path.GetFullPath(expected),StringComparison.OrdinalIgnoreCase);
    }
    [STAThread]
    public static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--self-test") {
            if(!IsRememberLabel("remember password")||!IsRememberLabel("Keep Password")||IsRememberLabel("Show password"))return 7;
            Console.WriteLine("WINBOX_AUTOFILL_LABELS_OK");return 0;
        }
        if(args.Length!=4)return 2;
        try {
            int pid;long ticks;
            if(!Int32.TryParse(args[0],out pid)||!Int64.TryParse(args[1],out ticks))return 2;
            string expected=Environment.GetEnvironmentVariable("SHIRO_WINBOX_VERIFIED_PATH");
            if(String.IsNullOrEmpty(expected)||String.IsNullOrEmpty(args[2])||String.IsNullOrEmpty(args[3]))return 2;
            using(Process p=Process.GetProcessById(pid)) {
                Form form=null;
                string reason="window-not-ready";
                var watch=Stopwatch.StartNew();
                while(watch.ElapsedMilliseconds<2500) {
                    if(!Identity(p,expected,ticks)){Console.WriteLine("REFUSED process-identity");return 3;}
                    form=Locate(pid,args[2],args[3],out reason);
                    if(form!=null)break;
                    if(reason=="remember-password-enabled"||reason=="multiple-login-forms"||reason=="unexpected-password-field")break;
                    Thread.Sleep(100);
                }
                if(form==null){Console.WriteLine("REFUSED "+reason);return 4;}
                Console.WriteLine("READY");Console.Out.Flush();
                // Fixed length UTF-8 bytes through the anonymous pipe, not argv/env.
                byte[] length=new byte[4];byte[] bytes=null;
                try {
                    using(Stream input=Console.OpenStandardInput()) {
                        ReadExact(input,length);
                        int size=BitConverter.ToInt32(length,0);
                        if(size<1||size>16384)return 5;
                        bytes=new byte[size];ReadExact(input,bytes);
                    }
                    Form current=Locate(pid,args[2],args[3],out reason);
                    if(!Identity(p,expected,ticks)||current==null||
                       !Automation.Compare(form.Window,current.Window)||
                       !Automation.Compare(form.Password,current.Password)||
                       !Automation.Compare(form.Connect,current.Connect)||!Automation.Compare(form.Keep,current.Keep))return 3;
                    string password=new UTF8Encoding(false,true).GetString(bytes);
                    current.PasswordValue.SetValue(password);
                    password=null;
                    // Revalidate the exact same target before clicking Connect.
                    Form verified=Locate(pid,args[2],args[3],out reason);
                    if(!Identity(p,expected,ticks)||verified==null||
                       !Automation.Compare(current.Window,verified.Window)||
                       !Automation.Compare(current.Password,verified.Password)||
                       !Automation.Compare(current.Connect,verified.Connect)||!Automation.Compare(current.Keep,verified.Keep))return 3;
                    verified.Invoke.Invoke();
                    Console.WriteLine("SUBMITTED");return 0;
                } finally {
                    Array.Clear(length,0,length.Length);
                    if(bytes!=null)Array.Clear(bytes,0,bytes.Length);
                }
            }
        } catch { Console.WriteLine("REFUSED automation-error");return 6; }
    }
    private static void ReadExact(Stream stream,byte[] buffer) {
        int offset=0;
        while(offset<buffer.Length) {
            int n=stream.Read(buffer,offset,buffer.Length-offset);
            if(n<=0)throw new EndOfStreamException();
            offset+=n;
        }
    }
}
