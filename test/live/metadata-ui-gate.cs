using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

try
{
    using var manifest = JsonDocument.Parse(Encoding.UTF8.GetString(Convert.FromBase64String("__MANIFEST__")));
    var config = manifest.RootElement;
    var testModel = config.GetProperty("testModel");
    var modelId = testModel.GetProperty("modelId").GetString();
    var testEffort = testModel.GetProperty("reasoningEffort").GetString();
    var executable = config.GetProperty("native").GetProperty("executable").GetString()!;
    using (var input = File.OpenRead(executable))
        if (Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant() != config.GetProperty("sha256").GetString())
            throw new Exception("Captured native executable changed");
    if (args.Any(argument => argument.StartsWith("--remote", StringComparison.Ordinal)))
    {
        string Option(string name)
        {
            var positions = Enumerable.Range(0, args.Length).Where(index => args[index] == name).ToArray();
            if (positions.Length != 1 || positions[0] + 1 >= args.Length) throw new Exception("Missing or duplicate native UI option");
            return args[positions[0] + 1];
        }
        if (Option("--model") != modelId) throw new Exception("Native UI test model must match the fixture");
        var endpoint = new Uri(Option("--remote"));
        if (endpoint.Scheme != "ws" || endpoint.Host != "127.0.0.1" || endpoint.Port <= 0)
            throw new Exception("Native UI test endpoint must be local");
        var efforts = new List<string>();
        for (var index = 0; index < args.Length; index++)
        {
            if (args[index] is "--remote" or "--model" or "--remote-auth-token-env")
            {
                if (++index >= args.Length) throw new Exception("Missing native UI option value");
            }
            else if (args[index] == "--no-alt-screen") { }
            else if (args[index] == "resume")
            {
                if (++index != args.Length - 1 || !Guid.TryParseExact(args[index], "D", out _)) throw new Exception("Invalid native UI resume");
            }
            else if (args[index] == "-c")
            {
                if (++index >= args.Length) throw new Exception("Missing native UI configuration");
                var pair = args[index].Split('=', 2);
                if (pair.Length != 2 || pair[0] != "model_reasoning_effort") throw new Exception("Unexpected native UI configuration");
                efforts.Add(JsonSerializer.Deserialize<string>(pair[1]) ?? throw new Exception("Missing native UI effort"));
            }
            else throw new Exception("Unexpected native UI option");
        }
        if (efforts.Count != 1 || (efforts[0] != "high" && efforts[0] != testEffort)) throw new Exception("Unexpected native UI effort");
        if (efforts[0] == "high")
        {
            var resume = Array.IndexOf(args, "resume");
            if (resume < 0 || resume + 2 != args.Length || !Guid.TryParseExact(args[resume + 1], "D", out var thread))
                throw new Exception("Missing native UI session");
            var session = thread.ToString("D");
            using var current = Process.GetCurrentProcess();
            var receipt = new { pid = Environment.ProcessId, identity = current.StartTime.ToUniversalTime().Ticks.ToString(), session, metadataOnly = true };
            var receiptPath = Path.Combine(config.GetProperty("receipts").GetString()!, session + ".json");
            var temporary = receiptPath + ".pending-" + Environment.ProcessId;
            using (var outputFile = new FileStream(temporary, FileMode.CreateNew))
                JsonSerializer.Serialize(outputFile, receipt);
            File.Move(temporary, receiptPath);
            // No native TUI, readiness banner or model request can pass this gate.
            Thread.Sleep(Timeout.Infinite);
            return 0;
        }
    }
    else
    {
        var position = 0;
        while (position < args.Length && args[position] == "-c")
        {
            if (++position >= args.Length) throw new Exception("Missing metadata configuration");
            var pair = args[position++].Split('=', 2);
            if (pair.Length != 2) throw new Exception("Invalid metadata configuration");
            using var value = JsonDocument.Parse(pair[1]);
            switch (pair[0])
            {
                case "agents.default_subagent_model":
                    if (value.RootElement.GetString() != modelId) throw new Exception("Native child model must match the fixture");
                    break;
                case "agents.default_subagent_reasoning_effort":
                    if (value.RootElement.GetString() != testEffort) throw new Exception("Native child effort must be Low");
                    break;
                case "model_catalog_json":
                    var path = value.RootElement.GetString();
                    if (path is null || !Path.IsPathFullyQualified(path) || !File.Exists(path)) throw new Exception("Missing captured native catalog");
                    break;
                case "mcp_servers.herdr_factory.command":
                case "mcp_servers.herdr_factory.args":
                    break;
                default: throw new Exception("Unexpected metadata configuration");
            }
        }
        var command = args.Skip(position).ToArray();
        var version = command.SequenceEqual(new[] { "--version" });
        var stdio = command.SequenceEqual(new[] { "app-server" }) || command.SequenceEqual(new[] { "app-server", "--listen", "stdio://" });
        var socket = command.Length == 7 && command.Take(6).SequenceEqual(new[] { "app-server", "--listen", "ws://127.0.0.1:0", "--ws-auth", "capability-token", "--ws-token-sha256" })
            && command[6].Length == 64 && command[6].All(Uri.IsHexDigit);
        if (!version && !stdio && !socket) throw new Exception("Only captured metadata entry points may launch without a native UI");
    }
    var piped = Console.IsInputRedirected && Console.IsOutputRedirected;
    var start = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = piped, WindowStyle = ProcessWindowStyle.Hidden,
        RedirectStandardInput = piped, RedirectStandardOutput = piped, RedirectStandardError = piped };
    foreach (var value in config.GetProperty("native").GetProperty("args").EnumerateArray()) start.ArgumentList.Add(value.GetString()!);
    foreach (var value in args) start.ArgumentList.Add(value);
    using var child = Process.Start(start) ?? throw new Exception("Native process unavailable");
    Task? output = null, diagnostics = null;
    if (piped)
    {
        _ = Task.Run(async () => { try { await Console.OpenStandardInput().CopyToAsync(child.StandardInput.BaseStream); }
            catch (IOException) { } finally { try { child.StandardInput.Close(); } catch (ObjectDisposedException) { } } });
        output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
        diagnostics = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
    }
    await child.WaitForExitAsync();
    if (piped) await Task.WhenAll(output!, diagnostics!);
    return child.ExitCode;
}
catch (Exception error) { Console.Error.WriteLine("Metadata UI test launcher rejected: " + error.Message); return 78; }
