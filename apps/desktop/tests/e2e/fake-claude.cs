// A program in Claude's place for the window journeys: `fake-claude.ts` compiles it into a made-up
// profile with the C# 5 compiler that Windows has. It never talks to the network. All it plays are
// the files in <profile>\fake, written by the journey as raw UTF-8 lines:
//   opening.jsonl      written as it starts
//   beginning.jsonl    written when the question arrives
//   ending.jsonl       written once the journey has made the file `finish`
//   interrupted.jsonl  written when the app asks it to stop
// With the file `stubborn` it ignores a stop, and does not end when its input does. It adds its process id to `starts` and that of a child it starts to `children`.
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

static class FakeClaude
{
    static readonly string Folder =
        Path.Combine(Environment.GetEnvironmentVariable("USERPROFILE"), "fake");
    static readonly Stream Output = Console.OpenStandardOutput();

    static void Play(string name)
    {
        byte[] lines = File.ReadAllBytes(Path.Combine(Folder, name));
        lock (Output)
        {
            Output.Write(lines, 0, lines.Length);
            Output.Flush();
        }
    }

    static void Note(string name, string line)
    {
        File.AppendAllText(Path.Combine(Folder, name), line + "\n", new UTF8Encoding(false));
    }

    static bool Stubborn()
    {
        return File.Exists(Path.Combine(Folder, "stubborn"));
    }

    static void EndWhenAsked()
    {
        string finish = Path.Combine(Folder, "finish");
        while (!File.Exists(finish)) Thread.Sleep(20);
        File.Delete(finish);
        Play("ending.jsonl");
    }

    static int Main()
    {
        Note("starts", Process.GetCurrentProcess().Id.ToString());
        ProcessStartInfo child = new ProcessStartInfo("ping.exe", "-n 600 127.0.0.1");
        child.UseShellExecute = false;
        child.CreateNoWindow = true;
        child.RedirectStandardOutput = true;
        Note("children", Process.Start(child).Id.ToString());
        Play("opening.jsonl");

        StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        string line;
        while ((line = input.ReadLine()) != null)
        {
            Note("received", line);
            if (line.Contains("\"control_request\""))
            {
                if (Stubborn()) continue;
                Play("interrupted.jsonl");
                return 1;
            }
            Play("beginning.jsonl");
            Thread ending = new Thread(EndWhenAsked);
            ending.IsBackground = true;
            ending.Start();
        }
        while (Stubborn()) Thread.Sleep(100);
        return 0;
    }
}
