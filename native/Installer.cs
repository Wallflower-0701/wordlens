using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Collections.Generic;
using System.Reflection;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace WordLens.Native {
  sealed class Installer : Form {
    public const string HostName = "com.wordlens.selection.v2";
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(IntPtr handle, StringBuilder path, uint length, uint flags);

    static void VerifyInstallationPath(string executable) {
      using (var file = File.OpenRead(executable)) {
        var path = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandle(file.SafeFileHandle.DangerousGetHandle(), path, (uint)path.Capacity, 0);
        if (length == 0 || length >= path.Capacity) throw new IOException("无法确认安装位置，未写入浏览器登记。");
        string actual = path.ToString();
        if (actual.StartsWith(@"\\?\", StringComparison.Ordinal)) actual = actual.Substring(4);
        if (!String.Equals(Path.GetFullPath(executable), actual, StringComparison.OrdinalIgnoreCase))
          throw new IOException("Windows 将辅助程序重定向到了应用专属目录，浏览器无法使用这份安装。请直接在文件资源管理器中双击安装程序或修复连接文件；不要从打包应用的终端启动安装。浏览器登记未更改。");
      }
    }
    readonly TextBox extensionId;
    readonly Label status;
    readonly Color mint = Color.FromArgb(232, 244, 238);
    public Installer(string id) {
      Text = "WordLens  ·  Windows 辅助组件";
      AutoScaleMode = AutoScaleMode.None;
      ClientSize = new Size(516, 410);
      StartPosition = FormStartPosition.CenterScreen; FormBorderStyle = FormBorderStyle.FixedDialog;
      MaximizeBox = false; ShowIcon = false; BackColor = Color.White; ForeColor = Popup.Ink;
      Font = new Font("Microsoft YaHei UI", 10);
      var brand = new Label { Text = "WordLens", Location = new Point(25, 20), Size = new Size(136, 35),
        Font = new Font("Segoe UI", 16, FontStyle.Bold), ForeColor = Popup.Accent, TextAlign = ContentAlignment.MiddleLeft };
      var version = new Label { Text = "Windows  ·  " + Program.Version, Location = new Point(322, 24), Size = new Size(167, 28),
        Font = new Font("Segoe UI", 10), ForeColor = Popup.Muted, TextAlign = ContentAlignment.MiddleRight };
      var title = new Label { Text = "原页面划词与图片识别", Location = new Point(25, 73), Size = new Size(464, 33),
        Font = new Font(Font.FontFamily, 14f, FontStyle.Bold) };
      var description = new Label {
        Text = "从 PDF 或演示文稿取词。复制模式只读 Ctrl+C 新复制的文字。\n在阅读器点击“识别本页”，可在本机提取图片中的英文。",
        ForeColor = Popup.Muted, Location = new Point(26, 114), Size = new Size(466, 59), Font = new Font(Font.FontFamily, 9.5f) };
      var label = new Label { Text = "粘贴“安装与帮助”中的扩展 ID", Location = new Point(25, 183), Size = new Size(462, 24),
        Font = new Font(Font.FontFamily, 10f, FontStyle.Bold) };
      extensionId = new TextBox { Text = id, Location = new Point(29, 215), Width = 458, Font = new Font("Consolas", 13f),
        AccessibleName = "WordLens 扩展 ID", BorderStyle = BorderStyle.FixedSingle, ForeColor = Popup.Ink };
      var install = ActionButton("安装 / 更新", 29, true);
      var uninstall = ActionButton("卸载注册", 187, false);
      status = new Label { Text = "仅为当前用户安装，无需管理员权限。组件不随系统启动。",
        Location = new Point(29, 324), Size = new Size(460, 77), ForeColor = Popup.Muted,
        UseMnemonic = false, AutoEllipsis = true, AccessibleName = "安装状态", Font = new Font(Font.FontFamily, 9.5f) };
      install.Click += delegate {
        try {
          Install(extensionId.Text.Trim());
          Report("安装完成。请在扩展面板点击“重新连接”。只需识别图片时，直接在阅读器中点击“识别本页”。", false);
        } catch (Exception e) { Report(e.Message, true); }
      };
      uninstall.Click += delegate {
        try { Unregister(); Report("已移除浏览器通信注册。辅助程序不再由插件启动。", false); }
        catch (Exception e) { Report(e.Message, true); }
      };
      Controls.AddRange(new Control[] { brand, version, title, description, label, extensionId, install, uninstall, status });
      AcceptButton = install;
      using (var screen = Graphics.FromHwnd(IntPtr.Zero)) {
        float scale = screen.DpiX / 96f;
        if (scale != 1f) Scale(new SizeF(scale, scale));
      }
    }
    Button ActionButton(string text, int left, bool primary) {
      var action = new Button { Text = text, Location = new Point(left, 263), Size = new Size(146, 41),
        FlatStyle = FlatStyle.Flat, BackColor = primary ? Popup.Accent : mint, ForeColor = primary ? Color.White : Popup.Accent,
        Font = new Font(Font.FontFamily, 10f, FontStyle.Bold), Cursor = Cursors.Hand };
      action.FlatAppearance.BorderSize = 0;
      action.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(15, 81, 68) : Color.FromArgb(217, 237, 228);
      return action;
    }
    void Report(string text, bool error) {
      status.ForeColor = error ? Color.FromArgb(155, 76, 33) : Popup.Accent; status.Text = text;
    }
    public static string DirectoryPath { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WordLens"); } }
    public static bool AllowedOrigin(string origin) {
      if (!Regex.IsMatch(origin ?? "", @"^chrome-extension://[a-p]{32}/?$")) return false;
      try {
        return OriginInManifest(origin, File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, HostName + ".json")));
      } catch { return false; }
    }
    public static bool OriginInManifest(string origin, string json) {
      if (!Regex.IsMatch(origin ?? "", @"^chrome-extension://[a-p]{32}/?$")) return false;
      var config = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(json);
      if (!String.Equals(config["name"] as string, HostName, StringComparison.Ordinal)) return false;
      return ((object[])config["allowed_origins"]).Cast<string>().Any(value => value.TrimEnd('/') == origin.TrimEnd('/'));
    }
    // A versioned executable lets a running browser finish its current session.
    internal static string ExecutableName { get { return "WordLens.Native-" + Program.Version + ".exe"; } }
    internal static bool OwnExecutable(string path, string folder) {
      return !String.IsNullOrEmpty(path) && Path.IsPathRooted(path) &&
        String.Equals(Path.GetDirectoryName(Path.GetFullPath(path)), Path.GetFullPath(folder), StringComparison.OrdinalIgnoreCase) &&
        Regex.IsMatch(Path.GetFileName(path), @"^WordLens\.Native-(?:v2|[0-9]+\.[0-9]+\.[0-9]+)\.exe$", RegexOptions.IgnoreCase);
    }
    static bool SameFile(string source, string target) {
      if (!File.Exists(target)) return false;
      using (var sum = SHA256.Create())
      using (var first = File.OpenRead(source))
      using (var second = File.OpenRead(target)) return sum.ComputeHash(first).SequenceEqual(sum.ComputeHash(second));
    }
    internal static void SaveManifest(string manifest, string executable, string id) {
      var origins = new HashSet<string>(StringComparer.Ordinal) { "chrome-extension://" + id + "/" };
      if (File.Exists(manifest)) {
        try {
          var old = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(File.ReadAllText(manifest));
          if (String.Equals(old["name"] as string, HostName, StringComparison.Ordinal) &&
              OwnExecutable(old["path"] as string, Path.GetDirectoryName(executable))) {
            foreach (object origin in (object[])old["allowed_origins"]) {
              if (origin is string && Regex.IsMatch((string)origin, @"^chrome-extension://[a-p]{32}/$")) origins.Add((string)origin);
            }
          }
        } catch { /* Rebuild an unreadable manifest with only the requested origin. */ }
      }
      var next = new { name = HostName, description = "WordLens selected text bridge", path = executable, type = "stdio", allowed_origins = origins.ToArray() };
      string temp = manifest + "." + Guid.NewGuid().ToString("N") + ".tmp";
      try {
        File.WriteAllText(temp, new JavaScriptSerializer().Serialize(next), new UTF8Encoding(false));
        if (File.Exists(manifest)) File.Replace(temp, manifest, null);
        else File.Move(temp, manifest);
      } finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public static void Install(string id) {
      if (!Regex.IsMatch(id ?? "", "^[a-p]{32}$")) throw new InvalidOperationException("请输入插件面板显示的 32 位扩展 ID。");
      Directory.CreateDirectory(DirectoryPath);
      string executable = Path.Combine(DirectoryPath, ExecutableName);
      string running = Assembly.GetExecutingAssembly().Location;
      if (!SameFile(running, executable)) {
        try { File.Copy(running, executable, true); }
        catch (IOException) { throw new IOException("无法更新程序文件。请先关闭“原页面划词”，再试一次。"); }
      }
      VerifyInstallationPath(executable);
      string manifest = Path.Combine(DirectoryPath, HostName + ".json");
      SaveManifest(manifest, executable, id);
      foreach (string browser in new[] { @"Software\Microsoft\Edge\NativeMessagingHosts\", @"Software\Google\Chrome\NativeMessagingHosts\" })
        using (var key = Registry.CurrentUser.CreateSubKey(browser + HostName)) key.SetValue("", manifest, RegistryValueKind.String);
    }
    public static void Unregister() {
      foreach (string browser in new[] { @"Software\Microsoft\Edge\NativeMessagingHosts\", @"Software\Google\Chrome\NativeMessagingHosts\" }) {
        string name = browser + HostName;
        using (var key = Registry.CurrentUser.OpenSubKey(name)) {
          if (key == null) continue;
          string expected = Path.Combine(DirectoryPath, HostName + ".json");
          if (!String.Equals(key.GetValue("") as string, expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("注册项不属于此安装位置，未更改。");
        }
        Registry.CurrentUser.DeleteSubKey(name, false);
      }
    }
  }
  static class SelfTests {
    public static int Run() {
      int passed = 0;
      try {
        using (var memory = new MemoryStream()) { Protocol.Write(memory, new { text = "Basic 中文 /ˈbeisik/" }); memory.Position = 0; var data = (Dictionary<string, object>)Protocol.Read(memory); if ((string)data["text"] != "Basic 中文 /ˈbeisik/") throw new Exception("UTF-8 roundtrip"); passed++; }
        foreach (byte[] invalid in new[] { new byte[] { 1, 0 }, new byte[] { 255, 255, 255, 127 }, new byte[] { 4, 0, 0, 0, 123 } }) {
          bool rejected = false; try { Protocol.Read(new MemoryStream(invalid)); } catch { rejected = true; } if (!rejected) throw new Exception("Invalid frame accepted"); passed++;
        }
        if (Installer.AllowedOrigin("https://example.com") || Installer.AllowedOrigin("chrome-extension://bad/")) throw new Exception("Origin accepted"); passed++;
        string origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
        string manifest = new JavaScriptSerializer().Serialize(new { name = Installer.HostName, allowed_origins = new[] { origin } });
        if (!Installer.OriginInManifest(origin, manifest) || Installer.OriginInManifest("chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/", manifest)) throw new Exception("Manifest origin validation"); passed++;
        string testDir = Path.Combine(Path.GetTempPath(), "WordLens-test-" + Guid.NewGuid().ToString("N"));
        string testPath = Path.Combine(testDir, Installer.HostName + ".json");
        string next = Path.Combine(testDir, Installer.ExecutableName);
        Directory.CreateDirectory(testDir);
        try {
          string second = new string('b',32);
          Installer.SaveManifest(testPath, Path.Combine(testDir, "WordLens.Native-v2.exe"), new string('a',32));
          Installer.SaveManifest(testPath, next, second);
          string updated = File.ReadAllText(testPath);
          if (!Installer.OriginInManifest(origin, updated) || !Installer.OriginInManifest("chrome-extension://" + second + "/", updated)) throw new Exception("Lost origin during update"); passed++;
          if (Installer.OwnExecutable(Path.Combine(Path.GetTempPath(), Installer.ExecutableName), testDir) ||
              Installer.OwnExecutable(Path.Combine(testDir, "unknown.exe"), testDir) ||
              !Installer.OwnExecutable(next, testDir)) throw new Exception("Incorrect installed path verification"); passed++;
        } finally {
          if (File.Exists(testPath)) File.Delete(testPath);
          Directory.Delete(testDir);
        }
        string[] selectionChecks = SelectionTests.Run();
        string[] popupChecks = PopupTests.Run();
        string[] copyChecks = CopySelection.Tests();
        string[] gestureChecks = SelectionGesture.Tests();
        Protocol.Write(Console.OpenStandardOutput(), new { type = "self-test", passed = passed + selectionChecks.Length + popupChecks.Length + copyChecks.Length + gestureChecks.Length, selectionChecks = selectionChecks, popupChecks = popupChecks, copyChecks=copyChecks, gestureChecks=gestureChecks }); return 0;
      } catch (Exception error) { Protocol.Write(Console.OpenStandardOutput(), new { type = "self-test", error = error.Message }); return 1; }
    }
  }
}
