// The optional icon next to the Windows clock: green while the dashboard answers, red while it does not.
// `crucible tray on` compiles it into the state's private dashboard folder and starts it from a sign-in task
// (src/dashboard/dashboard-tray.ts). It only reads the dashboard's record and health; a click runs `crucible dashboard`.
// Arguments: <node.exe> <crucible.mjs> <state> <dashboard record>. An update builds this file with the arguments of the
// release it replaces, so keep them.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Windows shows this name in its taskbar settings and in Task Manager.
[assembly: AssemblyTitle("Crucible dashboard icon")]
[assembly: AssemblyProduct("Crucible")]

sealed class Tray : ApplicationContext {
    const int CheckMs = 10000;
    readonly string node, crucible, state, record;
    readonly Icon running = Draw(Color.FromArgb(22, 163, 74), true), stopped = Draw(Color.FromArgb(220, 38, 38), false);
    readonly NotifyIcon icon = new NotifyIcon();
    readonly Timer timer = new Timer { Interval = 1 };
    // Never shown. Its window receives Task Scheduler's close request, so a stopped icon leaves the taskbar at once.
    readonly Form window = new Form { ShowInTaskbar = false };
    int failures;
    bool opening, closed;

    [STAThread]
    static int Main(string[] args) {
        if (args.Length != 4) return 2;
        Application.EnableVisualStyles();
        Application.Run(new Tray(args[0], args[1], args[2], args[3]));
        return 0;
    }

    Tray(string node, string crucible, string state, string record) {
        this.node = node; this.crucible = crucible; this.state = state; this.record = record;
        icon.Click += delegate { Open(); };
        window.FormClosed += delegate { closed = true; timer.Stop(); icon.Dispose(); ExitThread(); };
        GC.KeepAlive(window.Handle);
        // The first check runs from the timer too, once the message loop is up to receive its answer.
        timer.Tick += delegate { Check(); };
        timer.Start();
    }

    async void Check() {
        timer.Stop();
        var port = await Task.Run(() => ServingPort(record));
        if (closed) return;
        // One missed answer is a busy dashboard; two in a row are a stopped one.
        failures = port > 0 ? 0 : failures + 1;
        if (port > 0) Show(running, "Crucible dashboard is running on port " + port);
        else if (failures > 1 || !icon.Visible) Show(stopped, "Crucible dashboard is not running");
        timer.Interval = CheckMs;
        timer.Start();
    }

    void Show(Icon image, string text) {
        icon.Icon = image;
        icon.Text = text;
        icon.Visible = true;
    }

    // The port that serves this state, or 0. The recorded instance must answer: another program may hold the port.
    static int ServingPort(string record) {
        try {
            var json = new JavaScriptSerializer();
            Dictionary<string, object> server;
            // Share deletion: a starting dashboard replaces this file, and a plain read would make that fail.
            using (var file = new FileStream(record, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(file)) server = json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            var port = (int)server["port"];
            var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.Timeout = request.ReadWriteTimeout = 5000;
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream())) {
                var health = json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                return Equals(health["instance"], server["instance"]) ? port : 0;
            }
        } catch (Exception) { return 0; }
    }

    // `crucible dashboard` starts the dashboard when it is down and opens the page signed in.
    async void Open() {
        if (opening) return;
        opening = true;
        try {
            var error = await Task.Run(() => OpenDashboard());
            if (error != null && !closed) icon.ShowBalloonTip(10000, "The Crucible dashboard did not open", error, ToolTipIcon.Warning);
        } finally { opening = false; }
        if (!closed) Check();
    }

    string OpenDashboard() {
        try {
            var start = new ProcessStartInfo(node, Quote(crucible) + " dashboard --state " + Quote(state)) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = Path.GetDirectoryName(record),
            };
            using (var process = Process.Start(start)) {
                // Read beside the wait: a dashboard this starts may keep the pipe open for as long as it runs.
                var errors = process.StandardError.ReadToEndAsync();
                process.WaitForExit();
                if (process.ExitCode == 0) return null;
                var lines = (errors.Wait(2000) ? errors.Result : "").Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                var error = lines.Length > 0 ? lines[lines.Length - 1] : "Run crucible doctor to see why.";
                return error.Length > 250 ? error.Substring(0, 250) : error;
            }
        } catch (Exception failure) { return failure.Message; }
    }

    // A path ending in a backslash would escape the closing quote.
    static string Quote(string path) {
        var trailing = path.Length - path.TrimEnd('\\').Length;
        return "\"" + path + new string('\\', trailing) + "\"";
    }

    // A white check mark or cross on the color, so the state does not depend on telling green from red.
    static Icon Draw(Color color, bool up) {
        using (var bitmap = new Bitmap(32, 32))
        using (var canvas = Graphics.FromImage(bitmap))
        using (var fill = new SolidBrush(color))
        using (var pen = new Pen(Color.White, 4.5f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round }) {
            canvas.SmoothingMode = SmoothingMode.AntiAlias;
            canvas.FillEllipse(fill, 0.5f, 0.5f, 31, 31);
            if (up) canvas.DrawLines(pen, new[] { new PointF(9, 17), new PointF(14, 22), new PointF(23, 11) });
            else {
                canvas.DrawLine(pen, 11, 11, 21, 21);
                canvas.DrawLine(pen, 21, 11, 11, 21);
            }
            return Icon.FromHandle(bitmap.GetHicon());
        }
    }
}
