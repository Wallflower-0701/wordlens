using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading.Tasks;
using Windows.Media.Ocr;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace WordLens.Native {
  // Called only for a raster explicitly submitted by our own local reader.
  // No screen capture, disk files, clipboard or network are needed.
  static class PageOcr {
    internal const int MaxPixels = 4 * 1024 * 1024;
    internal static object Recognize(Dictionary<string, object> message) {
      object w, h, pixels;
      if (!message.TryGetValue("width", out w) || !(w is int) ||
          !message.TryGetValue("height", out h) || !(h is int) ||
          !message.TryGetValue("pixels", out pixels) || !(pixels is string))
        return Error("input");
      int width = (int)w, height = (int)h;
      if (width < 1 || height < 1 || width > 4096 || height > 4096 ||
          (long)width * height > MaxPixels ||
          ((string)pixels).Length != ((width * height + 2) / 3) * 4) return Error("input");
      try {
        var raw = Convert.FromBase64String((string)pixels);
        if (raw.Length != width * height) return Error("input");
        return Run(raw, width, height);
      } catch (FormatException) { return Error("input"); }
        catch { return Error("unavailable"); }
    }
    public static object Error(string code) { return new { type = "ocr-error", code = code }; }
    static object Run(byte[] bytes, int width, int height) {
      var language = OcrEngine.AvailableRecognizerLanguages.FirstOrDefault(
        l => l.LanguageTag.StartsWith("en-", StringComparison.OrdinalIgnoreCase) || l.LanguageTag == "en");
      if (language == null) return Error("language");
      if (width > OcrEngine.MaxImageDimension || height > OcrEngine.MaxImageDimension) return Error("size");
      var engine = OcrEngine.TryCreateFromLanguage(language);
      if (engine == null) return Error("language");
      // The in-box compiler references the individual WinMD files. The .NET
      // projection's extension methods reference the unified SDK Windows.winmd.
      var asBuffer = typeof(WindowsRuntimeBufferExtensions).GetMethod("AsBuffer", new[] { typeof(byte[]) });
      var buffer = (IBuffer)asBuffer.Invoke(null, new object[] { bytes });
      using (var bmp = SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Gray8, width, height)) {
        var op = engine.RecognizeAsync(bmp);
        var asTask = typeof(WindowsRuntimeSystemExtensions).GetMethods().Single(m => m.Name == "AsTask" &&
          m.IsGenericMethod && m.GetGenericArguments().Length == 1 && m.GetParameters().Length == 1 &&
          m.GetParameters()[0].ParameterType.Name == "IAsyncOperation" + (char)96 + "1");
        var job = (Task<OcrResult>)asTask.MakeGenericMethod(typeof(OcrResult)).Invoke(null, new object[] { op });
        var result = job.GetAwaiter().GetResult();
        var lines = new List<string>(); int length = 0;
        foreach (var line in result.Lines) {
          var value = line.Text.Trim();
          if (value.Length == 0) continue;
          length += value.Length + 1;
          if (length > 10000) return Error("dense");
          lines.Add(value);
        }
        return new { type = "ocr-result", lines = lines.ToArray() };
      }
    }
  }
}
