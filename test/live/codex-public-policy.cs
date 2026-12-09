using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

try
{
    using var manifest = JsonDocument.Parse(Encoding.UTF8.GetString(Convert.FromBase64String("__MANIFEST__")));
    var config = manifest.RootElement;
    var testModel = config.GetProperty("testModel");
    var modelId = testModel.GetProperty("modelId").GetString();
    var testEffort = testModel.GetProperty("reasoningEffort").GetString();
    static string Digest(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }
    var executable = config.GetProperty("executable").GetString()!;
    if (Digest(executable) != config.GetProperty("executableHash").GetString()) throw new Exception("Native executable changed");
    if (Digest(config.GetProperty("catalog").GetString()!) != config.GetProperty("catalogHash").GetString()) throw new Exception("Private model catalog changed");
    foreach (var source in config.GetProperty("sourceFiles").EnumerateArray())
        if (Digest(source.GetProperty("path").GetString()!) != source.GetProperty("sha256").GetString()) throw new Exception("Bound Codebase Memory launch source changed");
    var codebaseMemory = config.TryGetProperty("codebaseMemory", out var memory) ? memory : default;
    var validateOnly = args.Length > 0 && args[0] == "__validate_only";
    if (validateOnly) args = args.Skip(1).ToArray();
    static string CanonicalDirectory(string path) => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    var policy = config.GetProperty("policyArgs").EnumerateArray().Select(value => value.GetString()!).ToArray();
    var required = new Dictionary<string, string>(StringComparer.Ordinal);
    var seenCodebaseMemoryFields = new HashSet<string>(StringComparer.Ordinal);
    for (var index = 1; index < policy.Length; index += 2)
    {
        var pair = policy[index].Split('=', 2);
        required.Add(pair[0], pair[1]);
    }
    for (var index = 0; index < args.Length; index++)
    {
        var argument = args[index];
        if (argument is "--profile" or "-p" || argument.StartsWith("--profile=") || argument.StartsWith("-p") && argument.Length > 2)
            throw new Exception("Unqualified native profile override");
        string? setting = null;
        if (argument is "-c" or "--config") setting = ++index < args.Length ? args[index] : throw new Exception("Missing configuration value");
        else if (argument.StartsWith("--config=")) setting = argument[9..];
        else if (argument.StartsWith("-c") && argument.Length > 2) setting = argument[2..].TrimStart('=');
        if (setting is not null)
        {
            var pair = setting.Split('=', 2);
            if (pair.Length != 2) throw new Exception("Invalid configuration override");
            var key = pair[0].Trim();
            if (key.Length == 0) throw new Exception("Missing configuration key");
            if (required.TryGetValue(key, out var expected))
            {
                if (pair[1].Trim() != expected) throw new Exception("Conflicting model policy override");
            }
            else if (key == "tui.status_line")
            {
                using var footer = JsonDocument.Parse(pair[1]);
                if (footer.RootElement.ValueKind != JsonValueKind.Array) throw new Exception("Invalid native footer policy");
                var items = footer.RootElement.EnumerateArray().ToArray();
                if (items.Length < 3 || items.Any(item => item.ValueKind != JsonValueKind.String)
                    || items[0].GetString() != "thread-id" || items[1].GetString() != "model" || items[2].GetString() != "reasoning")
                    throw new Exception("Native footer must retain the required readiness fields");
            }
            else if (key == "tui.terminal_title")
            {
                using var title = JsonDocument.Parse(pair[1]);
                if (title.RootElement.ValueKind != JsonValueKind.Array || title.RootElement.GetArrayLength() != 0)
                    throw new Exception("Native terminal title override must be an empty array");
            }
            else if (key is "mcp_servers.herdr_factory.env.HERDR_CORE_PATH" or "mcp_servers.herdr_factory.env.HERDR_APP_PATH")
            {
                var name = key.Split('.').Last();
                if (!config.GetProperty("bridgePaths").TryGetProperty(name, out var bound))
                    throw new Exception("Unbound Herdr executable path");
                using var value = JsonDocument.Parse(pair[1]);
                var path = bound.GetProperty("path").GetString()!;
                if (value.RootElement.ValueKind != JsonValueKind.String || value.RootElement.GetString() != path
                    || Digest(path) != bound.GetProperty("sha256").GetString())
                    throw new Exception("Herdr executable binding changed");
            }
            else if (key.StartsWith("mcp_servers.herdr_factory_codebase_memory_mcp.", StringComparison.Ordinal))
            {
                if (codebaseMemory.ValueKind != JsonValueKind.Object) throw new Exception("Codebase Memory is not bound for this workspace");
                var settingName = key["mcp_servers.herdr_factory_codebase_memory_mcp.".Length..];
                var bindingField = settingName switch
                {
                    "command" => "executable",
                    "args" => "args",
                    "cwd" => "workspace",
                    "startup_timeout_sec" => "startupTimeout",
                    "enabled_tools" => "tools",
                    "env.CBM_CACHE_DIR" => "cache",
                    "env.CBM_RUNTIME_DIR" => "runtime",
                    _ => throw new Exception("Unqualified Codebase Memory setting")
                };
                seenCodebaseMemoryFields.Add(bindingField);
                if (bindingField == "startupTimeout")
                {
                    if (pair[1].Trim() != "60") throw new Exception("Codebase Memory timeout changed");
                }
                else if (bindingField == "args")
                {
                    using var value = JsonDocument.Parse(pair[1]);
                    if (value.RootElement.ValueKind != JsonValueKind.Array || value.RootElement.GetArrayLength() != 0)
                        throw new Exception("Codebase Memory arguments changed");
                }
                else if (bindingField == "tools")
                {
                    using var value = JsonDocument.Parse(pair[1]);
                    var expectedTools = codebaseMemory.GetProperty("tools").EnumerateArray().Select(item => item.GetString()).ToArray();
                    if (value.RootElement.ValueKind != JsonValueKind.Array
                        || !value.RootElement.EnumerateArray().Select(item => item.GetString()).SequenceEqual(expectedTools))
                        throw new Exception("Codebase Memory tool allowlist changed");
                }
                else
                {
                    using var value = JsonDocument.Parse(pair[1]);
                    var actual = value.RootElement.ValueKind == JsonValueKind.String ? value.RootElement.GetString() : null;
                    var path = codebaseMemory.GetProperty(bindingField).GetString()!;
                    var same = bindingField == "executable"
                        ? string.Equals(actual, path, StringComparison.OrdinalIgnoreCase) && Digest(path) == codebaseMemory.GetProperty("executableSha256").GetString()
                        : bindingField == "workspace"
                            ? Directory.Exists(path) && string.Equals(CanonicalDirectory(actual!), CanonicalDirectory(path), StringComparison.OrdinalIgnoreCase)
                            : string.Equals(CanonicalDirectory(actual!), CanonicalDirectory(path), StringComparison.OrdinalIgnoreCase);
                    if (!same) throw new Exception("Codebase Memory path differs from the prepared workspace/cache binding");
                }
            }
            // The Verifier disables native delegation with this exact literal.
            else if (setting != "features.multi_agent=false" && key is not "mcp_servers.herdr_factory.command" and not "mcp_servers.herdr_factory.args")
                throw new Exception("Unqualified native configuration override");
        }
        string? model = null;
        if (argument is "-m" or "--model") model = ++index < args.Length ? args[index] : throw new Exception("Missing model value");
        else if (argument.StartsWith("--model=")) model = argument[8..];
        else if (argument.StartsWith("-m") && argument.Length > 2) model = argument[2..].TrimStart('=');
        if (model is not null && model != modelId) throw new Exception("Conflicting root model override");
    }
    if (codebaseMemory.ValueKind == JsonValueKind.Object && seenCodebaseMemoryFields.Count > 0
        && !new[] { "executable", "args", "workspace", "startupTimeout", "tools", "cache", "runtime" }.All(seenCodebaseMemoryFields.Contains))
        throw new Exception("The complete workspace-bound Codebase Memory configuration is required");
    if (validateOnly) return 0;
    var remoteScope = config.TryGetProperty("remoteGrant", out var configuredGrant) ? configuredGrant.GetProperty("path").GetString() : null;
    var captureMetadataServer = false;
    bool UsesPrivateWorkspace() => string.Equals(CanonicalDirectory(Environment.CurrentDirectory), configuredGrant.GetProperty("workspace").GetString(), StringComparison.OrdinalIgnoreCase)
        && string.Equals(Environment.GetEnvironmentVariable("CODEX_HOME"), configuredGrant.GetProperty("home").GetString(), StringComparison.OrdinalIgnoreCase);
    if (remoteScope is not null && Digest(Path.Combine(configuredGrant.GetProperty("home").GetString()!, "config.toml")) != configuredGrant.GetProperty("configHash").GetString())
        throw new Exception("Metadata remote private configuration changed");
    if (config.GetProperty("metadataOnly").GetBoolean())
    {
        var remote = args.Length > 0 && args[0] == "--remote";
        if (remote)
        {
            var grantPath = remoteScope;
            if (grantPath is null || !File.Exists(grantPath + ".arm"))
            {
                // A metadata owner cannot become interactive after its initial launch.
                // The controller must stop it before granting a later owner access.
                await Task.Delay(Timeout.Infinite);
                return 78;
            }
            if (!UsesPrivateWorkspace())
                throw new Exception("Metadata remote workspace or private home changed");
            if (args.Length != 13 || !Uri.TryCreate(args[1], UriKind.Absolute, out var endpoint)
                || endpoint.Scheme != "ws" || endpoint.Host != "127.0.0.1" || endpoint.Port <= 0 || endpoint.AbsolutePath != "/"
                || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0 || endpoint.UserInfo.Length != 0
                || args[2] != "--remote-auth-token-env" || args[3] != "HERDR_FACTORY_CODEX_WORKER_TOKEN"
                || string.IsNullOrEmpty(Environment.GetEnvironmentVariable(args[3]))
                || args[4] != "--model" || args[5] != modelId || args[6] != "-c" || args[7] != $"model_reasoning_effort=\"{testEffort}\""
                || args[8] != "-c" || !args[9].StartsWith("tui.status_line=", StringComparison.Ordinal)
                || args[10] != "--no-alt-screen" || args[11] != "resume" || !Guid.TryParseExact(args[12], "D", out _))
                throw new Exception("Metadata remote client arguments do not match the guarded Codex continuation");
            var armed = File.ReadAllBytes(grantPath + ".arm");
            using var requested = JsonDocument.Parse(armed);
            if (requested.RootElement.GetProperty("session").GetString() != args[12])
                throw new Exception("Metadata remote arm does not name the retained Codex thread");
            var wait = Stopwatch.StartNew();
            while (!File.Exists(grantPath) && wait.Elapsed < TimeSpan.FromSeconds(30)) await Task.Delay(75);
            if (!File.Exists(grantPath)) throw new Exception("Metadata remote client did not receive a continuation grant");
            var issued = File.ReadAllBytes(grantPath);
            if (!armed.SequenceEqual(issued)) throw new Exception("Metadata remote grant does not name the retained Codex thread");
            using var approval = JsonDocument.Parse(issued);
            if (approval.RootElement.GetProperty("session").GetString() != args[12])
                throw new Exception("Metadata remote grant does not name the retained Codex thread");
            using var binding = JsonDocument.Parse(File.ReadAllBytes(grantPath + ".server"));
            var actual = binding.RootElement;
            var capabilityHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Environment.GetEnvironmentVariable(args[3])!))).ToLowerInvariant();
            using var serverProcess = Process.GetProcessById(actual.GetProperty("pid").GetInt32());
            if (actual.GetProperty("endpoint").GetString() != args[1] || actual.GetProperty("capabilityHash").GetString() != capabilityHash
                || serverProcess.HasExited || serverProcess.StartTime.ToUniversalTime().Ticks != actual.GetProperty("created").GetInt64())
                throw new Exception("Metadata remote client does not match the owned app-server capability");
            if (!issued.SequenceEqual(File.ReadAllBytes(grantPath))) throw new Exception("Metadata remote grant changed before admission");
            using var claim = new FileStream(grantPath + ".claimed", FileMode.CreateNew, FileAccess.Write, FileShare.None);
            claim.Write(issued);
        }
        var version = args.SequenceEqual(new[] { "--version" });
        var server = args.Length == 7 && args[0] == "app-server" && args[1] == "--listen"
            && args[2] == "ws://127.0.0.1:0" && args[3] == "--ws-auth" && args[4] == "capability-token"
            && args[5] == "--ws-token-sha256" && args[6].Length == 64 && args[6].All(Uri.IsHexDigit);
        if (!version && !server && !remote) throw new Exception("Metadata-only launch admits only version and authenticated app-server startup");
        captureMetadataServer = server && remoteScope is not null;
        if (captureMetadataServer && !UsesPrivateWorkspace()) throw new Exception("Metadata app-server workspace or private home changed");
    }
    var piped = Console.IsInputRedirected && Console.IsOutputRedirected;
    var start = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = piped, WindowStyle = ProcessWindowStyle.Hidden,
        RedirectStandardInput = piped, RedirectStandardOutput = piped, RedirectStandardError = piped };
    foreach (var value in config.GetProperty("fixedArgs").EnumerateArray()) start.ArgumentList.Add(value.GetString()!);
    foreach (var value in policy) start.ArgumentList.Add(value);
    foreach (var value in args) start.ArgumentList.Add(value);
    using var child = Process.Start(start) ?? throw new Exception("Native process unavailable");
    Task? output = null, diagnostics = null;
    if (piped)
    {
        _ = Task.Run(async () =>
        {
            try { await Console.OpenStandardInput().CopyToAsync(child.StandardInput.BaseStream); }
            catch (IOException) { /* Native shutdown may close its input first. */ }
            finally { try { child.StandardInput.Close(); } catch (ObjectDisposedException) { } }
        });
        output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
        diagnostics = captureMetadataServer
            ? ForwardMetadataServer(child, remoteScope!, args[6])
            : child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
    }
    await child.WaitForExitAsync();
    if (piped) await Task.WhenAll(output!, diagnostics!);
    return child.ExitCode;
}
catch (Exception error)
{
    Console.Error.WriteLine("Guarded public Codex test launch rejected: " + error.Message);
    return 78;
}

static async Task ForwardMetadataServer(Process child, string grant, string capabilityHash)
{
    var recorded = false;
    while (await child.StandardError.ReadLineAsync() is { } line)
    {
        if (!recorded)
        {
            var endpoint = Regex.Match(line, @"ws://127\.0\.0\.1:[1-9][0-9]*").Value;
            if (endpoint.Length > 0)
            {
                var path = grant + ".server";
                File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(new { endpoint, capabilityHash, pid = child.Id, created = child.StartTime.ToUniversalTime().Ticks }));
                File.Move(path + ".tmp", path, overwrite: true);
                recorded = true;
            }
        }
        Console.Error.WriteLine(line);
    }
}
