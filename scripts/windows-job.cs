using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Diagnostics;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

// A handle duplicated into the worker owns its descendants until the worker exits.
// No breakaway flags or resource ceilings are set.
public static class FactoryProcessJob {
    const string VerificationJob = @"Global\herdr-factory-verification-v1";
    const string VerificationGate = @"Global\herdr-factory-verification-gate-v1";
    const string BridgedVerificationJob = @"Global\herdr-factory-bridged-verification-v1";
    const string BridgedVerificationGate = @"Global\herdr-factory-bridged-verification-gate-v1";

    public static int Main(string[] args) {
        try {
            if ((args.Length == 3 || args.Length == 6) && (args[0] == "verification-slot" || args[0] == "verification-slot-short")) {
                HoldVerificationSlot(args, args[0] == "verification-slot-short");
                return 0;
            }
            if ((args.Length == 4 || args.Length == 7) && args[0] == "verification-slot-holders") {
                ReadVerificationSlotHolders(args);
                return 0;
            }
            if (args.Length >= 4 && args[0] == "check") return RunCheck(args);
            if (args.Length == 2 && args[0] == "checkout-lock") { HoldCheckoutLock(args[1]); return 0; }
            if (args.Length == 5 && args[0] == "remove-directory" ||
                args.Length == 8 && args[0] == "guarded-worktree-remove") return RunDirectoryOperation(args);
            if (args.Length == 5 && args[0] == "inspect-test-scratch" ||
                args.Length == 6 && args[0] == "remove-test-scratch") return RunDirectoryOperation(args);
            if (args.Length == 5 && args[0] == "exclusive-check") { HoldExclusiveCheck(int.Parse(args[1]), long.Parse(args[2]), args[3], args[4]); return 0; }
            if (args.Length >= 7 && args[0] == "launch-contained") { LaunchContained(args); return 0; }
            if (args.Length == 4 && args[0] == "observe-worker-exit") { ObserveWorkerExit(int.Parse(args[1]), long.Parse(args[2]), args[3]); return 0; }
            if (args.Length == 7 && args[0] == "watch-check") { WatchCheck(args[1], int.Parse(args[2]), long.Parse(args[3]), args[4], int.Parse(args[5]), long.Parse(args[6])); return 0; }
            if (args.Length == 3 && args[0] == "stop-owned") { Console.WriteLine(StopOwnedProcess(int.Parse(args[1]), long.Parse(args[2]))); return 0; }
            if (args.Length == 4 && args[0] == "test-services") { ReadTestServices(args[1], args[2], long.Parse(args[3])); return 0; }
            if (args.Length == 4 && args[0] == "test-job") {
                var records = TestJob(args[1], int.Parse(args[2]), long.Parse(args[3]), null, 0, 0);
                new DataContractJsonSerializer(typeof(List<TestServiceObservation>)).WriteObject(Console.OpenStandardOutput(), records);
                return 0;
            }
            if (args.Length >= 8 && (args.Length - 6) % 2 == 0 && args[0] == "stop-test-job") {
                var expected = new Dictionary<int, long>();
                for (int i = 6; i < args.Length; i += 2) expected.Add(int.Parse(args[i]), long.Parse(args[i + 1]));
                TestJob(args[1], int.Parse(args[2]), long.Parse(args[3]), expected, int.Parse(args[4]), long.Parse(args[5]));
                Console.WriteLine("ok"); return 0;
            }
            if (args.Length == 5 && args[0] == "member") { Console.WriteLine(Member(args[1], int.Parse(args[2]), long.Parse(args[3]), args[4])); return 0; }
            if (args.Length == 4 && args[0] == "lease-caller") { Console.WriteLine(LeaseCaller(int.Parse(args[1]), int.Parse(args[2]), int.Parse(args[3]))); return 0; }
            if (args.Length == 5 && args[0] == "lease-ancestry") {
                Console.WriteLine(LeaseAncestry(int.Parse(args[1]), long.Parse(args[2]), int.Parse(args[3]), long.Parse(args[4]))); return 0;
            }
            if (args.Length == 3 && args[0] == "watch-acl" && (args[2] == "full" || args[2] == "queue")) {
                ReadWatchAccess(args[1], args[2] == "full"); return 0;
            }
            if (args.Length == 2 && args[0] == "lease-acl") {
                if (!IsAbsoluteDrivePath(args[1])) throw new ArgumentException("Expected an absolute machine lease database path.");
                ReadQueueAccess(Path.GetDirectoryName(args[1]), args[1]); return 0;
            }
            if (args.Length == 2 && args[0] == "live-identity") {
                var created = LiveCreationTime(int.Parse(args[1]));
                Console.WriteLine(created == 0 ? "absent" : created.ToString(System.Globalization.CultureInfo.InvariantCulture));
                return 0;
            }
            if (args.Length == 4 && args[0] == "bind-superagent-wake") { BindSuperagentWake(args[1], int.Parse(args[2]), long.Parse(args[3])); return 0; }
            if (args.Length == 2 && args[0] == "in-superagent-wake") { Console.WriteLine(SuperagentWakeMembership(int.Parse(args[1]))); return 0; }
            if (args.Length == 2 && args[0] == "chat-cli-ancestors") { Console.WriteLine(ChatCliAncestors(int.Parse(args[1]))); return 0; }
            if (args.Length == 3 && args[0] == "chat-command-line") { WriteChatCommandLine(int.Parse(args[1]), long.Parse(args[2])); return 0; }
            if (args.Length == 1 && args[0] == "scope") { Console.WriteLine(LocalJobScope()); return 0; }
            if (args.Length == 1 && args[0] == "tcp-listeners") { WriteTcpListeners(); return 0; }
            if (args.Length == 3 && args[0] == "tcp-peer-user") { Console.WriteLine(TcpPeerUser(int.Parse(args[1]), int.Parse(args[2]))); return 0; }
            if (args.Length == 4 && args[0] == "attach") Attach(int.Parse(args[1]), long.Parse(args[2]), args[3]);
            else if (args.Length == 3 && args[0] == "inspect") Console.WriteLine(Inspect(args[1], bool.Parse(args[2])));
            else if (args.Length == 2 && args[0] == "identity") {
                try {
                    using (var process = System.Diagnostics.Process.GetProcessById(int.Parse(args[1])))
                        Console.WriteLine(process.StartTime.ToUniversalTime().Ticks);
                } catch (ArgumentException) { Console.WriteLine("absent"); }
            }
            else throw new ArgumentException("Invalid worker job command");
            return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }

    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool sorted, int family, int tableClass, uint reserved);

    // Every TCP socket with no remote end, as "address port pid" lines, read from the kernel's table (#863).
    // Some Windows builds report listener states that netstat cannot name, and netstat then leaves those sockets out,
    // so a socket counts here whatever state Windows reports for it.
    static void WriteTcpListeners() {
        foreach (int family in new[] {2, 23}) {
            IntPtr table = IntPtr.Zero;
            try {
                int size = 0;
                uint result = 122;
                for (int attempt = 0; attempt < 8 && result == 122; attempt++) {
                    if (table != IntPtr.Zero) { Marshal.FreeHGlobal(table); table = IntPtr.Zero; }
                    if (size > 0) table = Marshal.AllocHGlobal(size);
                    result = GetExtendedTcpTable(table, ref size, false, family, 5, 0);
                }
                if (result != 0) {
                    // A machine without IPv6 has no IPv6 table; the IPv4 table must always be readable.
                    if (family == 23) continue;
                    throw new Win32Exception((int)result);
                }
                int count = Marshal.ReadInt32(table);
                int rowSize = family == 2 ? 24 : 56;
                for (int index = 0; index < count; index++) {
                    IntPtr row = IntPtr.Add(table, 4 + index * rowSize);
                    byte[] local = new byte[family == 2 ? 4 : 16], remote = new byte[local.Length];
                    int localPort, remotePort, pid;
                    if (family == 2) {
                        Marshal.Copy(IntPtr.Add(row, 4), local, 0, 4);
                        localPort = NetworkPort(row, 8);
                        Marshal.Copy(IntPtr.Add(row, 12), remote, 0, 4);
                        remotePort = NetworkPort(row, 16);
                        pid = Marshal.ReadInt32(row, 20);
                    } else {
                        Marshal.Copy(row, local, 0, 16);
                        localPort = NetworkPort(row, 20);
                        Marshal.Copy(IntPtr.Add(row, 24), remote, 0, 16);
                        remotePort = NetworkPort(row, 44);
                        pid = Marshal.ReadInt32(row, 52);
                    }
                    if (remotePort != 0 || Array.Exists(remote, value => value != 0)) continue;
                    string address = new System.Net.IPAddress(local).ToString();
                    Console.WriteLine((family == 2 ? address : "[" + address + "]") + " " + localPort + " " + pid);
                }
            } finally { if (table != IntPtr.Zero) Marshal.FreeHGlobal(table); }
        }
    }

    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr information, int length, out int needed);
    [DllImport("advapi32.dll")]
    static extern bool EqualSid(IntPtr first, IntPtr second);

    // Whether the process on the client end of a loopback connection (its port, then the listener's port) runs as the user of
    // this helper, from the kernel's TCP connection table (#903). "same <pid>" or "other <pid>"; "unknown" when the connection is not
    // found exactly once among loopback-to-loopback rows or the token cannot be read; "denied <pid>" when Windows denies access to the
    // peer's process or token, which does not say whose it is. The caller refuses everything but "same".
    static string TcpPeerUser(int peerPort, int serverPort) {
        var found = new List<int>();
        foreach (int family in new[] {2, 23}) {
            IntPtr table = IntPtr.Zero;
            try {
                int size = 0;
                uint result = 122;
                for (int attempt = 0; attempt < 8 && result == 122; attempt++) {
                    if (table != IntPtr.Zero) { Marshal.FreeHGlobal(table); table = IntPtr.Zero; }
                    if (size > 0) table = Marshal.AllocHGlobal(size);
                    result = GetExtendedTcpTable(table, ref size, false, family, 4, 0); // TCP_TABLE_OWNER_PID_CONNECTIONS
                }
                if (result != 0) {
                    if (family == 23) continue;
                    throw new Win32Exception((int)result);
                }
                int count = Marshal.ReadInt32(table);
                int rowSize = family == 2 ? 24 : 56;
                for (int index = 0; index < count; index++) {
                    IntPtr row = IntPtr.Add(table, 4 + index * rowSize);
                    int localPort = NetworkPort(row, family == 2 ? 8 : 20), remotePort = NetworkPort(row, family == 2 ? 16 : 44);
                    if (localPort == peerPort && remotePort == serverPort && LoopbackAddress(row, family == 2 ? 4 : 0, family) && LoopbackAddress(row, family == 2 ? 12 : 24, family)) found.Add(Marshal.ReadInt32(row, family == 2 ? 20 : 52));
                }
            } finally { if (table != IntPtr.Zero) Marshal.FreeHGlobal(table); }
        }
        if (found.Count != 1 || found[0] <= 0) return "unknown";
        int pid = found[0];
        IntPtr process = OpenProcess(0x1000, false, pid); // Query limited information.
        if (process == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5 ? "denied " + pid : "unknown";
        IntPtr token = IntPtr.Zero, ownToken = IntPtr.Zero;
        try {
            if (!OpenProcessToken(process, 8, out token)) return Marshal.GetLastWin32Error() == 5 ? "denied " + pid : "unknown";
            Check(OpenProcessToken(GetCurrentProcess(), 8, out ownToken)); // TOKEN_QUERY
            IntPtr peerUser = ReadTokenUser(token), ownUser = ReadTokenUser(ownToken);
            try { return (EqualSid(Marshal.ReadIntPtr(peerUser), Marshal.ReadIntPtr(ownUser)) ? "same " : "other ") + pid; }
            finally { Marshal.FreeHGlobal(peerUser); Marshal.FreeHGlobal(ownUser); }
        } finally {
            if (token != IntPtr.Zero) CloseHandle(token);
            if (ownToken != IntPtr.Zero) CloseHandle(ownToken);
            CloseHandle(process);
        }
    }

    // TOKEN_USER (TokenUser = 1): a SID pointer into the same buffer. The caller frees the buffer.
    static IntPtr ReadTokenUser(IntPtr token) {
        int needed;
        GetTokenInformation(token, 1, IntPtr.Zero, 0, out needed);
        if (needed <= 0) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr buffer = Marshal.AllocHGlobal(needed);
        if (!GetTokenInformation(token, 1, buffer, needed, out needed)) {
            int error = Marshal.GetLastWin32Error();
            Marshal.FreeHGlobal(buffer);
            throw new Win32Exception(error);
        }
        return buffer;
    }

    // 127.0.0.0/8, ::1 or an IPv4-mapped 127.x.x.x address: a connection to the dashboard from anywhere else is never the local sign-in.
    static bool LoopbackAddress(IntPtr row, int offset, int family) {
        if (family == 2) return Marshal.ReadByte(row, offset) == 127;
        var bytes = new byte[16];
        for (int index = 0; index < 16; index++) bytes[index] = Marshal.ReadByte(row, offset + index);
        bool zeros = true;
        for (int index = 0; index < 15; index++) if (bytes[index] != 0) zeros = false;
        if (zeros && bytes[15] == 1) return true;
        for (int index = 0; index < 10; index++) if (bytes[index] != 0) return false;
        return bytes[10] == 0xff && bytes[11] == 0xff && bytes[12] == 127;
    }

    // A port sits in network byte order in the low two bytes of its field.
    static int NetworkPort(IntPtr row, int offset) {
        return Marshal.ReadByte(row, offset) << 8 | Marshal.ReadByte(row, offset + 1);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry {
        public uint Size, Usage;
        public int Pid;
        public IntPtr DefaultHeap;
        public uint Module, Threads;
        public int ParentPid, Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);

    static long LiveCreationTime(int pid) {
        IntPtr process = OpenProcess(0x101000, false, pid); // Query limited information and synchronize.
        if (process == IntPtr.Zero) return 0;
        try {
            long created, exited, kernel, user;
            return WaitForSingleObject(process, 0) == 258 && GetProcessTimes(process, out created, out exited, out kernel, out user)
                ? DateTime.FromFileTimeUtc(created).Ticks : 0;
        } finally { CloseHandle(process); }
    }

    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, int size, out IntPtr read);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder image, ref int length);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, [Out] IntPtr[] info, int size, out int returned);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CommandLineToArgvW(string commandLine, out int count);

    static byte[] ReadProcessBytes(IntPtr process, long address, int size) {
        if (address <= 0) return null;
        var buffer = new byte[size];
        IntPtr read;
        return ReadProcessMemory(process, new IntPtr(address), buffer, size, out read) && read.ToInt64() == size ? buffer : null;
    }

    static long ProcessPointer(byte[] bytes, int offset, int width) {
        return width == 8 ? BitConverter.ToInt64(bytes, offset) : BitConverter.ToUInt32(bytes, offset);
    }

    // Same PEB layout as the checkout current-directory inspector. Read the
    // command line and environment pointer from the same process handle.
    static byte[] TestProcessParameters(IntPtr process, out int width) {
        width = IntPtr.Size;
        int returned;
        var basic = new IntPtr[6];
        if (NtQueryInformationProcess(process, 0, basic, basic.Length * width, out returned) != 0) return null;
        long peb = basic[1].ToInt64();
        if (width == 8) {
            var wow64 = new IntPtr[1];
            if (NtQueryInformationProcess(process, 26, wow64, width, out returned) != 0) return null;
            if (wow64[0] != IntPtr.Zero) { peb = wow64[0].ToInt64(); width = 4; }
        }
        var pointer = ReadProcessBytes(process, peb + (width == 8 ? 0x20 : 0x10), width);
        return pointer == null ? null : ReadProcessBytes(process, ProcessPointer(pointer, 0, width), width == 8 ? 0x88 : 0x4c);
    }

    static string TestProcessCommandLine(IntPtr process, byte[] parameters, int width) {
        int offset = width == 8 ? 0x70 : 0x40;
        int size = BitConverter.ToUInt16(parameters, offset);
        if (size == 0 || size % 2 != 0) return null;
        var bytes = ReadProcessBytes(process, ProcessPointer(parameters, offset + width, width), size);
        return bytes == null ? null : Encoding.Unicode.GetString(bytes);
    }

    static string[] TestProcessArguments(IntPtr process, byte[] parameters, int width) {
        var words = CommandLineWords(TestProcessCommandLine(process, parameters, width));
        return words == null ? null : words.GetRange(1, words.Count - 1).ToArray();
    }

    static List<string> CommandLineWords(string commandLine) {
        if (commandLine == null) return null;
        int count;
        var argv = CommandLineToArgvW(commandLine, out count);
        if (argv == IntPtr.Zero) return null;
        try {
            var words = new List<string>();
            for (int i = 0; i < count; i++) words.Add(Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size)));
            return words;
        } finally { LocalFree(argv); }
    }

    // Only the two ownership markers and the Core session name leave the
    // environment lookup. Bound reads to readable pages and fail closed.
    static bool TestServiceEnvironment(IntPtr process, long address, string temporary, string owner, out string session) {
        session = null;
        if (address <= 0 || address % 2 != 0) return false;
        bool matchesTemporary = false, matchesOwner = false;
        var entry = new StringBuilder();
        const int limit = 128 * 1024;
        for (int offset = 0; offset < limit;) {
            int size = Math.Min(4096 - (int)((address + offset) % 4096), limit - offset);
            var bytes = ReadProcessBytes(process, address + offset, size);
            if (bytes == null) return false;
            for (int i = 0; i < bytes.Length; i += 2) {
                char character = BitConverter.ToChar(bytes, i);
                if (character != '\0') { entry.Append(character); continue; }
                if (entry.Length == 0) return matchesTemporary && matchesOwner;
                string value = entry.ToString();
                entry.Length = 0;
                if (value.StartsWith("TEMP=", StringComparison.OrdinalIgnoreCase))
                    matchesTemporary = String.Equals(value.Substring(5), temporary, StringComparison.OrdinalIgnoreCase);
                else if (value.StartsWith("HERDR_FACTORY_CHECK_OWNER=", StringComparison.OrdinalIgnoreCase))
                    matchesOwner = value.Substring(26) == owner;
                else if (value.StartsWith("HC_SESSION=", StringComparison.OrdinalIgnoreCase))
                    session = value.Substring(11);
            }
            offset += size;
        }
        return false;
    }

    [DataContract]
    sealed class TestServiceObservation {
        [DataMember] public int pid;
        [DataMember] public string identity, name;
        [DataMember(EmitDefaultValue=false)] public string session;
        [DataMember(EmitDefaultValue=false)] public string[] args;
    }

    static bool TestServiceImage(string name) {
        return name == "hc.exe" || name == "node.exe" || name == "temporal.exe";
    }

    static TestServiceObservation ReadTestService(int pid, string name, string temporary, string owner, long since) {
        IntPtr process = OpenProcess(0x101410, false, pid); // Query information, read memory, synchronize.
        if (process == IntPtr.Zero) return null;
        try {
            long created, exited, kernel, user;
            if (WaitForSingleObject(process, 0) != 258 || !GetProcessTimes(process, out created, out exited, out kernel, out user)) return null;
            long identity = DateTime.FromFileTimeUtc(created).Ticks;
            if (identity < since) return null;
            // Confirm the image from this handle in case the snapshot PID was reused.
            int length = 32768;
            var image = new StringBuilder(length);
            if (!QueryFullProcessImageName(process, 0, image, ref length) ||
                !String.Equals(Path.GetFileName(image.ToString()), name, StringComparison.OrdinalIgnoreCase)) return null;
            int width;
            var parameters = TestProcessParameters(process, out width);
            if (parameters == null) return null;
            string session;
            if (!TestServiceEnvironment(process, ProcessPointer(parameters, width == 8 ? 0x80 : 0x48, width), temporary, owner, out session)) return null;
            string[] args = name == "hc.exe" ? null : TestProcessArguments(process, parameters, width);
            if (name == "node.exe" && args != null && !Array.Exists(args, arg => Regex.IsMatch(arg, @"(^|[/\\])src[/\\]dashboard\.(ts|js)$", RegexOptions.IgnoreCase))) return null;
            if (name == "temporal.exe" && args != null && (args.Length < 2 || args[0] != "server" || args[1] != "start-dev")) return null;
            return new TestServiceObservation { pid = pid, identity = identity.ToString(), name = name,
                session = name == "hc.exe" ? session : null, args = args };
        } finally { CloseHandle(process); }
    }

    static void ReadTestServices(string temporary, string owner, long since) {
        var matches = new List<TestServiceObservation>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            Check(Process32First(snapshot, ref entry));
            do {
                string name = entry.Name.ToLowerInvariant();
                if (!TestServiceImage(name)) continue;
                var match = ReadTestService(entry.Pid, name, temporary, owner, since);
                if (match != null) matches.Add(match);
            } while (Process32Next(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }
        new DataContractJsonSerializer(typeof(List<TestServiceObservation>)).WriteObject(Console.OpenStandardOutput(), matches);
    }

    static Dictionary<int, int> ProcessParents() {
        var parents = new Dictionary<int, int>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            Check(Process32First(snapshot, ref entry));
            do { parents[entry.Pid] = entry.ParentPid; } while (Process32Next(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }
        return parents;
    }

    static bool HasLiveAncestor(Dictionary<int, int> parents, int target, long targetCreated, int ancestor, long ancestorCreated) {
        if (targetCreated == 0 || ancestorCreated == 0) return false;
        var seen = new HashSet<int>();
        int parent;
        long childCreated = targetCreated;
        for (int child = target; child != ancestor; child = parent) {
            if (!seen.Add(child) || !parents.TryGetValue(child, out parent) || parent <= 0) return false;
            long parentCreated = parent == ancestor ? ancestorCreated : LiveCreationTime(parent);
            // Windows retains the original parent PID, even after it has been reused.
            if (parentCreated == 0 || parentCreated > childCreated) return false;
            childCreated = parentCreated;
        }
        return true;
    }

    static string LeaseAncestry(int requester, long requesterCreated, int owner, long ownerCreated) {
        var parents = ProcessParents();
        if (LiveCreationTime(requester) != requesterCreated) return "unverified";
        var seen = new HashSet<int>();
        int pid = requester;
        for (long created = requesterCreated; created >= ownerCreated;) {
            if (pid == owner && created == ownerCreated) return "inside";
            int parent;
            if (!seen.Add(pid) || !parents.TryGetValue(pid, out parent)) return "unverified";
            if (parent == 0) return "unrelated";
            long parentCreated = LiveCreationTime(parent);
            // A missing or reused parent may hide a still-live ancestor.
            if (parentCreated == 0 || parentCreated > created) return "unverified";
            pid = parent;
            created = parentCreated;
        }
        return "unrelated";
    }

    static string LeaseCaller(int command, int caller, int target) {
        var parents = ProcessParents();
        int parent;
        long callerCreated = LiveCreationTime(caller), commandCreated = LiveCreationTime(command);
        if (!parents.TryGetValue(command, out parent) || parent != caller || callerCreated == 0 || callerCreated > commandCreated)
            return "unrelated";
        // PowerShell invokes the shim through cmd. A shell executing a build owns its own leases.
        while (IsCrucibleCommandShim(caller, callerCreated)) {
            if (!parents.TryGetValue(caller, out parent) || parent <= 0) return "unrelated";
            long parentCreated = LiveCreationTime(parent);
            if (parentCreated == 0 || parentCreated > callerCreated) return "unrelated";
            caller = parent;
            callerCreated = parentCreated;
        }
        if (target == 0) target = caller;
        long targetCreated = LiveCreationTime(target);
        if (!HasLiveAncestor(parents, target, targetCreated, caller, callerCreated)) return "unrelated";
        var culture = System.Globalization.CultureInfo.InvariantCulture;
        return target.ToString(culture) + " " + targetCreated.ToString(culture);
    }

    static bool IsCrucibleCommandShim(int pid, long identity) {
        IntPtr process = OpenProcess(0x101410, false, pid); // Query information, read memory, synchronize.
        if (process == IntPtr.Zero) return false;
        try {
            if (CreationTicks(process) != identity) throw new InvalidOperationException("The lease caller changed");
            int length = 32768, width;
            var image = new StringBuilder(length);
            Check(QueryFullProcessImageName(process, 0, image, ref length));
            if (!String.Equals(Path.GetFileName(image.ToString()), "cmd.exe", StringComparison.OrdinalIgnoreCase)) return false;
            var parameters = TestProcessParameters(process, out width);
            string commandLine = parameters == null ? null : TestProcessCommandLine(process, parameters, width);
            if (commandLine == null) throw new InvalidOperationException("The lease caller command line is unavailable");
            const RegexOptions options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
            var shell = Regex.Match(commandLine, @"^(?:""[^""]+""|[^\s""]+)\s+(?:/(?:[adsqu]|[efv]:(?:on|off))\s+)*/c\s*(.+)$", options);
            if (!shell.Success) return false;
            string command = shell.Groups[1].Value.Trim();
            // cmd /c can quote the whole command when it starts with a quoted path or call.
            if (command.EndsWith("\"", StringComparison.Ordinal) && Regex.IsMatch(command, @"^""(?:""|call\s)", options))
                command = command.Substring(1, command.Length - 2);
            var script = Regex.Match(command, @"^(?:call\s+)?(?:""([^""]+)""|([^\s""]+))(?=\s|$)", options);
            if (!script.Success) return false;
            string path = script.Groups[1].Success ? script.Groups[1].Value : script.Groups[2].Value;
            if (!String.Equals(Path.GetFileName(path), "crucible.cmd", StringComparison.OrdinalIgnoreCase)) return false;
            bool quoted = false;
            foreach (char character in command) {
                if (character == '"') quoted = !quoted;
                else if (!quoted && "&|()<>^".IndexOf(character) >= 0) return false;
            }
            return !quoted;
        } finally { CloseHandle(process); }
    }

    static void HoldCheckoutLock(string key) {
        using (var mutex = new Mutex(false, @"Local\herdr-factory-checkout-" + key)) {
            bool owned;
            try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; }
            if (!owned) { Console.WriteLine("busy"); return; }
            try {
                Console.WriteLine("ready");
                var request = Console.ReadLine();
                if (request == null) return;
                try {
                    var fields = request.Split(' ');
                    for (int index = 0; index < fields.Length; index++)
                        fields[index] = Encoding.UTF8.GetString(Convert.FromBase64String(fields[index]));
                    if (!((fields.Length == 5 || fields.Length == 7) && fields[0] == "remove-empty-directory" ||
                          fields.Length == 8 && fields[0] == "remove-checkout"))
                        throw new ArgumentException("Invalid checkout removal command");
                    RunDirectoryOperation(fields, true);
                } catch (Exception error) {
                    Console.WriteLine("error " + Convert.ToBase64String(Encoding.UTF8.GetBytes(error.Message)));
                }
                Console.ReadLine();
            }
            finally { mutex.ReleaseMutex(); }
        }
    }

    const string ChangedDuringCleanup = "Worktree changed during cleanup";
    const uint DirectoryAttribute = 0x10, ReparseAttribute = 0x400;
    const uint ListDirectory = 1, ReadAttributes = 0x80, DeleteAccess = 0x10000;
    const uint ShareRead = 1, OpenExisting = 3, OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
    [StructLayout(LayoutKind.Sequential)]
    struct FileInformation {
        public uint Attributes, CreatedLow, CreatedHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        public ulong Index { get { return ((ulong)IndexHigh << 32) | IndexLow; } }
        public string Identity {
            get {
                long created = ((long)CreatedHigh << 32) | CreatedLow;
                return Volume + ":" + Index + ":" + NanosecondsSinceUnixEpoch(created);
            }
        }
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, IntPtr buffer, int length);
    [StructLayout(LayoutKind.Sequential)]
    struct FileBasicInformation {
        public long Created, Accessed, Written, Changed;
        public uint Attributes;
    }
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, out FileBasicInformation info, int length);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref uint flags, int length);
    [StructLayout(LayoutKind.Sequential)]
    struct NtName { public ushort Length, MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct NtObject { public int Length; public IntPtr Root, Name; public uint Attributes; public IntPtr Security, Quality; }
    [StructLayout(LayoutKind.Sequential)]
    struct NtIoStatus { public IntPtr Status, Information; }
    [DllImport("ntdll.dll")]
    static extern int NtCreateFile(out IntPtr handle, uint access, ref NtObject attributes, out NtIoStatus status,
        IntPtr size, uint fileAttributes, uint share, uint creation, uint options, IntPtr ea, uint eaLength);
    [DllImport("ntdll.dll")]
    static extern uint RtlNtStatusToDosError(int status);

    static SafeFileHandle OpenDirectoryEntry(string path, uint access, uint share) {
        var handle = CreateFileW(path, access, share, IntPtr.Zero, OpenExisting, OpenReparsePoint | BackupSemantics, IntPtr.Zero);
        if (handle.IsInvalid) {
            int error = Marshal.GetLastWin32Error(); handle.Dispose();
            throw new Win32Exception(error, "Cannot open cleanup entry " + path + ": " + new Win32Exception(error).Message);
        }
        return handle;
    }
    static SafeFileHandle OpenDirectoryChild(SafeFileHandle directory, string name, uint access, uint share) {
        if (name.Length == 0 || name == "." || name == ".." || name.IndexOfAny(new[] { ':', '\\', '/' }) >= 0)
            throw new IOException("Invalid cleanup path component");
        var text = Marshal.StringToHGlobalUni(name);
        var descriptor = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NtName)));
        try {
            ushort length = checked((ushort)(name.Length * 2));
            Marshal.StructureToPtr(new NtName { Length = length, MaximumLength = length, Buffer = text }, descriptor, false);
            var attributes = new NtObject { Length = Marshal.SizeOf(typeof(NtObject)), Root = directory.DangerousGetHandle(), Name = descriptor };
            IntPtr opened; NtIoStatus io;
            const uint Synchronize = 0x00100000, SynchronousIo = 0x20, NtBackupIntent = 0x4000, NtOpen = 1;
            int status = NtCreateFile(out opened, access | Synchronize, ref attributes, out io, IntPtr.Zero, 0,
                share, NtOpen, OpenReparsePoint | NtBackupIntent | SynchronousIo, IntPtr.Zero, 0);
            GC.KeepAlive(directory);
            if (status < 0) throw new Win32Exception((int)RtlNtStatusToDosError(status),
                "Cannot open cleanup entry " + name + ": " + new Win32Exception((int)RtlNtStatusToDosError(status)).Message);
            return new SafeFileHandle(opened, true);
        } finally { Marshal.FreeHGlobal(descriptor); Marshal.FreeHGlobal(text); }
    }
    static FileInformation ReadDirectoryEntry(SafeFileHandle handle) {
        FileInformation entry;
        Check(GetFileInformationByHandle(handle, out entry));
        return entry;
    }
    [DataContract]
    sealed class WatchAccessSnapshot {
        [DataMember] public string User;
        [DataMember] public bool Elevated;
        [DataMember] public WatchPathAccess Watcher;
        [DataMember] public List<WatchPathAccess> Ancestors = new List<WatchPathAccess>();
        [DataMember] public List<WatchPathAccess> Files = new List<WatchPathAccess>();
    }
    [DataContract]
    sealed class WatchPathAccess {
        [DataMember] public string Path, Owner;
        [DataMember] public uint Attributes, ReparseTag, Links;
        [DataMember] public bool Protected;
        [DataMember] public List<WatchAce> Aces;
    }
    [DataContract]
    sealed class WatchAce {
        [DataMember] public int Type, Flags, Qualifier, Mask;
        [DataMember] public string Sid;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct FileAttributeTagInformation { public uint Attributes, ReparseTag; }
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, out FileAttributeTagInformation info, int length);
    [DllImport("advapi32.dll")]
    static extern uint GetSecurityInfo(SafeFileHandle handle, int type, uint securityInformation,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")]
    static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);

    static RawSecurityDescriptor ReadPathDescriptor(SafeFileHandle handle) {
        const int FileObject = 1;
        const uint OwnerAndDacl = 5;
        IntPtr descriptor;
        uint status = GetSecurityInfo(handle, FileObject, OwnerAndDacl,
            IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out descriptor);
        if (status != 0) throw new Win32Exception((int)status);
        try {
            var bytes = new byte[GetSecurityDescriptorLength(descriptor)];
            Marshal.Copy(descriptor, bytes, 0, bytes.Length);
            return new RawSecurityDescriptor(bytes, 0);
        } finally { LocalFree(descriptor); }
    }

    static bool IsAbsoluteDrivePath(string path) {
        return Regex.IsMatch(path, @"^[a-zA-Z]:\\(?:[^\\/:]+(?:\\[^\\/:]+)*)?\z") &&
            !Array.Exists(path.Split('\\'), part => part == "." || part == "..");
    }
    static IEnumerable<string> DriveAncestors(string path) {
        // String slicing preserves the exact component names returned by realpath.
        for (; path != null; path = path.Length == 3 ? null : path.Substring(0, Math.Max(3, path.LastIndexOf('\\'))))
            yield return path;
    }
    static void RequireExactPath(string path) {
        if (Regex.IsMatch(path, @"[. ](?:[\\/]|$)"))
            throw new IOException("Cannot verify '" + path + "' because a name ends in a dot or space.");
    }

    const uint ReadControl = 0x20000, ShareAll = 7;

    static WatchPathAccess ReadWatchPath(string path, List<WatchPathAccess> files = null) {
        RequireExactPath(path);
        uint access = ReadControl | ReadAttributes | (files == null ? 0u : ListDirectory);
        using (var handle = CreateFileW(@"\\?\" + path, access, ShareAll, IntPtr.Zero,
                OpenExisting, OpenReparsePoint | BackupSemantics, IntPtr.Zero)) {
            if (handle.IsInvalid) {
                int error = Marshal.GetLastWin32Error();
                if (error == 2 || error == 3) return null;
                throw new Win32Exception(error);
            }
            var file = ReadDirectoryEntry(handle);
            var result = new WatchPathAccess { Path = path, Attributes = file.Attributes, Links = file.Links };
            if ((file.Attributes & ReparseAttribute) != 0) {
                const int FileAttributeTagInfo = 9;
                FileAttributeTagInformation tag;
                Check(GetFileInformationByHandleEx(handle, FileAttributeTagInfo, out tag, Marshal.SizeOf(typeof(FileAttributeTagInformation))));
                result.ReparseTag = tag.ReparseTag;
            }
            var raw = ReadPathDescriptor(handle);
            result.Owner = raw.Owner == null ? null : raw.Owner.Value;
            result.Protected = (raw.ControlFlags & ControlFlags.DiscretionaryAclProtected) != 0;
            if (raw.DiscretionaryAcl != null) {
                result.Aces = new List<WatchAce>();
                foreach (GenericAce ace in raw.DiscretionaryAcl) {
                    var rule = ace as QualifiedAce;
                    result.Aces.Add(rule == null ? new WatchAce { Type = (int)ace.AceType, Flags = (int)ace.AceFlags, Qualifier = -1 }
                        : new WatchAce { Type = (int)ace.AceType, Flags = (int)ace.AceFlags, Qualifier = (int)rule.AceQualifier,
                            Mask = rule.AccessMask, Sid = rule.SecurityIdentifier.Value });
                }
            }
            if (files != null && (file.Attributes & (DirectoryAttribute | ReparseAttribute)) == DirectoryAttribute) {
                foreach (var child in DirectoryChildren(handle))
                    files.Add(ReadWatchPath(path + "\\" + child.Name));
            }
            return result;
        }
    }

    static void ReadWatchAccess(string state, bool full) {
        if (!IsAbsoluteDrivePath(state))
            throw new ArgumentException("The watcher state is not an absolute drive path.");
        var directory = state.TrimEnd('\\') + "\\watcher";
        ReadQueueAccess(directory, directory + "\\queue.sqlite", full ? state : null);
    }

    static void ReadQueueAccess(string directory, string database, string ancestorRoot = null) {
        var result = new WatchAccessSnapshot();
        using (var identity = WindowsIdentity.GetCurrent()) {
            result.User = identity.User.Value;
            result.Elevated = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        if (ancestorRoot != null) {
            foreach (var path in DriveAncestors(ancestorRoot))
                result.Ancestors.Add(ReadWatchPath(path));
        }
        result.Watcher = ReadWatchPath(directory, ancestorRoot != null ? result.Files : null);
        if (ancestorRoot == null && result.Watcher != null && (result.Watcher.Attributes & (DirectoryAttribute | ReparseAttribute)) == DirectoryAttribute) {
            foreach (var suffix in new[] { "", "-wal", "-shm", "-journal" }) result.Files.Add(ReadWatchPath(database + suffix));
        }
        new DataContractJsonSerializer(typeof(WatchAccessSnapshot)).WriteObject(Console.OpenStandardOutput(), result);
    }

    static void RequirePlainDirectory(FileInformation entry) {
        if ((entry.Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute)
            throw new IOException("Cleanup directory changed ownership or is a reparse point");
    }

    static long NanosecondsSinceUnixEpoch(long ticks) {
        return (ticks - 116444736000000000L) * 100;
    }
    static string ManifestEntry(SafeFileHandle handle, FileInformation entry) {
        if ((entry.Attributes & ReparseAttribute) == 0 && (entry.Attributes & DirectoryAttribute) != 0)
            return "d:" + entry.Identity;
        FileBasicInformation info;
        Check(GetFileInformationByHandleEx(handle, 0, out info, Marshal.SizeOf(typeof(FileBasicInformation))));
        return ((entry.Attributes & ReparseAttribute) == 0 ? "f:" : "l:") + entry.Identity + ":" +
            NanosecondsSinceUnixEpoch(info.Written) + ":" + NanosecondsSinceUnixEpoch(info.Changed);
    }
    static Dictionary<string, string> ReadManifest(string encoded) {
        var manifest = new Dictionary<string, string>(StringComparer.Ordinal);
        if (encoded.Length != 0) {
            var fields = encoded.Split('\0');
            for (int index = 0; index < fields.Length; index += 2) manifest.Add(fields[index], fields[index + 1]);
        }
        return manifest;
    }
    static ProcessStartInfo ProjectGit(string repo, string command) {
        var start = new ProcessStartInfo("git.exe", "-c core.longpaths=true " + command) {
            WorkingDirectory = repo, UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true
        };
        RestrictProjectGitEnvironment(start);
        return start;
    }

    static void RestrictProjectGitEnvironment(ProcessStartInfo start) {
        var variables = start.EnvironmentVariables;
        var prompt = variables["GIT_TERMINAL_PROMPT"];
        var keys = new string[variables.Count];
        variables.Keys.CopyTo(keys, 0);
        foreach (var key in keys)
            if (key.StartsWith("GIT_", StringComparison.OrdinalIgnoreCase)) variables.Remove(key);
        if (prompt == "0") variables["GIT_TERMINAL_PROMPT"] = prompt;
    }

    static void CheckCheckoutRegistration(string repo, string expected) {
        var start = ProjectGit(repo, "worktree list --porcelain -z");
        start.RedirectStandardOutput = true;
        start.StandardOutputEncoding = new UTF8Encoding(false, true);
        var pathField = expected.Substring(0, expected.IndexOf('\0'));
        using (var git = Process.Start(start)) {
            var output = git.StandardOutput.ReadToEndAsync();
            var errors = git.StandardError.ReadToEndAsync();
            if (!git.WaitForExit(60000)) {
                git.Kill(); git.WaitForExit();
                throw new IOException("Cannot verify Git worktree registration: Git timed out");
            }
            if (git.ExitCode != 0) throw new IOException("Cannot verify Git worktree registration: " + errors.GetAwaiter().GetResult());
            foreach (var record in output.GetAwaiter().GetResult().Split(new[] { "\0\0" }, StringSplitOptions.RemoveEmptyEntries)) {
                if (!record.StartsWith(pathField + "\0", StringComparison.Ordinal)) continue;
                if (record == expected) return;
                foreach (var field in record.Split('\0'))
                    if (field == "locked" || field.StartsWith("locked ", StringComparison.Ordinal))
                        throw new IOException("Worktree registration is locked");
                break;
            }
            throw new IOException(ChangedDuringCleanup + ": Git registration changed");
        }
    }

    static int RunDirectoryOperation(string[] args, bool checkout = false) {
        // Bind traversal to the checked state handle, then open components one at a time without following links.
        var parts = args[1].Split('\\');
        bool inspectScratch = args[0] == "inspect-test-scratch";
        bool removeScratch = args[0] == "remove-test-scratch";
        uint share = inspectScratch ? 7u : ShareRead; // Read-only inventory must allow concurrent test writers.
        var held = new List<SafeFileHandle>();
        try {
            var parent = OpenDirectoryEntry(args[3], ListDirectory | ReadAttributes, share);
            held.Add(parent);
            var origin = ReadDirectoryEntry(parent);
            RequirePlainDirectory(origin);
            if (!inspectScratch && origin.Identity != args[4]) throw new IOException("Cleanup boundary changed ownership");
            for (int index = 0; index < parts.Length - 1; index++) {
                parent = OpenDirectoryChild(parent, parts[index], ListDirectory | ReadAttributes, share);
                held.Add(parent);
                RequirePlainDirectory(ReadDirectoryEntry(parent));
            }
            bool protect = args[0] == "guarded-worktree-remove";
            var manifest = args[0] == "remove-checkout" ? ReadManifest(args[7]) : null;
            using (var root = OpenDirectoryChild(parent, parts[parts.Length - 1],
                ListDirectory | ReadAttributes | (protect || inspectScratch ? 0 : DeleteAccess), share)) {
                var entry = ReadDirectoryEntry(root);
                RequirePlainDirectory(entry);
                if (inspectScratch) {
                    var scratch = new TestScratchUsage();
                    if (args[2] == "tree") MeasureTestScratch(root, entry, scratch, share);
                    Console.WriteLine(entry.Identity + " " + origin.Identity + " " + scratch.Bytes + " " +
                        scratch.Newest + " " + (scratch.SkipEvidence ? "2" : scratch.Protected ? "1" : "0"));
                    return 0;
                }
                if (entry.Identity != args[2]) throw new IOException("Cleanup directory changed ownership");
                if (protect) {
                    // Git validates this backlink before either its checkout walk or registration deletion.
                    using (var dotGit = OpenDirectoryChild(root, ".git", ListDirectory | ReadAttributes, 0)) {
                        if ((ReadDirectoryEntry(dotGit).Attributes & (DirectoryAttribute | ReparseAttribute)) != 0)
                            throw new IOException("Worktree metadata changed ownership or is a reparse point");
                        return RunGuardedGitRemoval(args[5], args[6], bool.Parse(args[7]));
                    }
                }
                long bytes = 0;
                if (checkout && args.Length >= 7) CheckCheckoutRegistration(args[5], args[6]);
                if (args[0] == "remove-empty-directory") DeleteDirectoryEntry(root, entry);
                else {
                    if (removeScratch) {
                        var scratch = new TestScratchUsage();
                        MeasureTestScratch(root, entry, scratch, share);
                        if (scratch.Protected || scratch.Newest >= long.Parse(args[5]))
                            throw new IOException("Test scratch contains protected or recently changed files");
                    }
                    bytes = RemoveDirectoryEntry(root, entry, manifest, scratchAncestors: removeScratch ? held : null);
                }
                Console.WriteLine((checkout ? "ok " : "") + bytes);
            }
            return 0;
        } catch (Win32Exception error) {
            if (inspectScratch && (error.NativeErrorCode == 2 || error.NativeErrorCode == 3)) {
                Console.WriteLine("missing");
                return 0;
            }
            if (checkout && (error.NativeErrorCode == 2 || error.NativeErrorCode == 3 || error.NativeErrorCode == 145))
                throw new IOException(ChangedDuringCleanup, error);
            throw;
        } finally { foreach (var parent in held) parent.Dispose(); }
    }
    static int RunGuardedGitRemoval(string repo, string checkout, bool locked) {
        var start = ProjectGit(repo, "worktree remove --force " + (locked ? "--force " : "") + "-- " + Quote(checkout));
        // Hold the backlink even if the Node process exits while Git is running.
        using (var git = Process.Start(start)) {
            git.ErrorDataReceived += (sender, line) => { if (line.Data != null) Console.Error.WriteLine(line.Data); };
            git.BeginErrorReadLine();
            if (!git.WaitForExit(60000)) {
                git.Kill(); git.WaitForExit();
                throw new IOException("Guarded Git worktree removal timed out");
            }
            git.WaitForExit();
            return git.ExitCode;
        }
    }

    sealed class CleanupChild {
        public string Name;
        public ulong Index;
        public uint Attributes;
    }
    static List<CleanupChild> DirectoryChildren(SafeFileHandle directory, bool restart = false) {
        // FILE_ID_BOTH_DIR_INFO. Enumerate through the already-verified directory handle.
        const int bufferSize = 64 * 1024;
        var buffer = Marshal.AllocHGlobal(bufferSize);
        var children = new List<CleanupChild>();
        try {
            int kind = restart ? 11 : 10;
            while (GetFileInformationByHandleEx(directory, kind, buffer, bufferSize)) {
                kind = 10;
                int offset = 0, next;
                do {
                    var record = IntPtr.Add(buffer, offset);
                    string name = Marshal.PtrToStringUni(IntPtr.Add(record, 104), Marshal.ReadInt32(record, 60) / 2);
                    if (name != "." && name != "..") children.Add(new CleanupChild {
                        Name = name, Index = (ulong)Marshal.ReadInt64(record, 96), Attributes = (uint)Marshal.ReadInt32(record, 56)
                    });
                    next = Marshal.ReadInt32(record);
                    offset += next;
                } while (next != 0);
            }
            int error = Marshal.GetLastWin32Error();
            if (error != 18) throw new Win32Exception(error); // ERROR_NO_MORE_FILES
            return children;
        } finally { Marshal.FreeHGlobal(buffer); }
    }
    sealed class TestScratchUsage {
        public long Bytes, Newest;
        public bool Protected, SkipEvidence;
    }
    static bool SkipScratchEvidence(CleanupChild child) {
        return (child.Attributes & ReparseAttribute) != 0 ||
            child.Name.Equals("retain-scratch", StringComparison.OrdinalIgnoreCase);
    }
    static bool ProtectedScratchEntry(CleanupChild child) {
        return SkipScratchEvidence(child) || child.Name.Equals(".git", StringComparison.OrdinalIgnoreCase) ||
            child.Name.Equals("factory.sqlite", StringComparison.OrdinalIgnoreCase);
    }
    static void MeasureTestScratch(SafeFileHandle handle, FileInformation entry, TestScratchUsage usage, uint share) {
        long written = ((((long)entry.WriteHigh << 32) | entry.WriteLow) - 116444736000000000L) / 10000;
        usage.Newest = Math.Max(usage.Newest, written);
        if ((entry.Attributes & DirectoryAttribute) == 0) {
            usage.Bytes += ((long)entry.SizeHigh << 32) | entry.SizeLow;
            return;
        }
        foreach (var child in DirectoryChildren(handle)) {
            if (ProtectedScratchEntry(child)) usage.Protected = true;
            if (SkipScratchEvidence(child)) usage.SkipEvidence = true;
            if ((child.Attributes & ReparseAttribute) != 0) continue;
            uint list = (child.Attributes & DirectoryAttribute) != 0 ? ListDirectory : 0;
            try {
                using (var opened = OpenDirectoryChild(handle, child.Name, ReadAttributes | list, share)) {
                    var current = ReadDirectoryEntry(opened);
                    if (current.Index != child.Index || (current.Attributes & (DirectoryAttribute | ReparseAttribute)) !=
                        (child.Attributes & (DirectoryAttribute | ReparseAttribute)))
                        throw new IOException("Test scratch entry changed during inspection: " + child.Name);
                    MeasureTestScratch(opened, current, usage, share);
                }
            } catch (Win32Exception error) {
                // A concurrent cleanup can leave an enumerated child missing or delete-pending.
                if (error.NativeErrorCode != 2 && error.NativeErrorCode != 3 && error.NativeErrorCode != 303) throw;
            }
        }
    }
    static long RemoveDirectoryEntry(SafeFileHandle handle, FileInformation entry,
        Dictionary<string, string> manifest = null, string prefix = "", List<SafeFileHandle> scratchAncestors = null) {
        const uint kind = DirectoryAttribute | ReparseAttribute;
        long bytes = 0;
        if ((entry.Attributes & kind) == DirectoryAttribute) {
            RequirePlainDirectory(ReadDirectoryEntry(handle));
            bool protectScratch = scratchAncestors != null;
            var children = DirectoryChildren(handle, protectScratch);
            if (protectScratch && children.Exists(ProtectedScratchEntry))
                throw new IOException("Test scratch contains a protected entry");
            // Keep Git metadata available until every other path has been removed.
            var git = children.Find(child => child.Name.Equals(".git", StringComparison.OrdinalIgnoreCase));
            if (git != null) { children.Remove(git); children.Add(git); }
            if (manifest != null)
                foreach (var child in children)
                    if (!manifest.ContainsKey(prefix + child.Name)) throw new IOException(ChangedDuringCleanup);
            if (protectScratch) scratchAncestors.Add(handle);
            try {
                foreach (var child in children) {
                    RequirePlainDirectory(ReadDirectoryEntry(handle));
                    uint list = (child.Attributes & kind) == DirectoryAttribute ? ListDirectory : 0;
                    using (var opened = OpenDirectoryChild(handle, child.Name, ReadAttributes | DeleteAccess | list, ShareRead)) {
                        var current = ReadDirectoryEntry(opened);
                        if (current.Index != child.Index || (current.Attributes & kind) != (child.Attributes & kind))
                            throw new IOException("Cleanup entry changed ownership or reparse state: " + child.Name);
                        string key = prefix + child.Name;
                        if (manifest != null && manifest[key] != ManifestEntry(opened, current))
                            throw new IOException(ChangedDuringCleanup);
                        bytes += RemoveDirectoryEntry(opened, current, manifest, key + "/", scratchAncestors);
                    }
                }
            } finally { if (protectScratch) scratchAncestors.RemoveAt(scratchAncestors.Count - 1); }
        }
        // Each handle was opened relative to its pinned parent without following reparse points.
        // Rechecking the chain keeps the delete bound to the verified run root.
        if (scratchAncestors != null)
            foreach (var ancestor in scratchAncestors) RequirePlainDirectory(ReadDirectoryEntry(ancestor));
        var final = DeleteDirectoryEntry(handle, entry);
        if ((entry.Attributes & kind) == 0 && (scratchAncestors == null || final.Links == 1))
            bytes = ((long)entry.SizeHigh << 32) | entry.SizeLow;
        return bytes;
    }
    static FileInformation DeleteDirectoryEntry(SafeFileHandle handle, FileInformation entry) {
        const uint kind = DirectoryAttribute | ReparseAttribute;
        var final = ReadDirectoryEntry(handle);
        if (final.Identity != entry.Identity || (final.Attributes & kind) != (entry.Attributes & kind))
            throw new IOException("Cleanup entry changed before deletion");
        uint disposition = 0x1 | 0x2 | 0x10; // Delete, POSIX semantics, ignore read-only attribute.
        Check(SetFileInformationByHandle(handle, 21, ref disposition, sizeof(uint)));
        return final;
    }
    static string LocalJobScope() {
        using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var identity = machine.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
        using (var process = Process.GetCurrentProcess())
        using (var sha = SHA256.Create()) {
            Guid guid;
            if (identity == null || !Guid.TryParse(identity.GetValue("MachineGuid") as string, out guid))
                throw new InvalidOperationException("Windows Job Object scope is unavailable");
            var scope = guid.ToString("D") + "|" + process.SessionId.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(scope))).Replace("-", "").ToLowerInvariant();
        }
    }
    static string Quote(string value) {
        var result = new StringBuilder("\""); int slashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') { slashes++; continue; }
            result.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes); result.Append(ch); slashes = 0;
        }
        result.Append('\\', slashes * 2); return result.Append('"').ToString();
    }
    static bool SameProcess(int pid, long identity) {
        try { using (var process = Process.GetProcessById(pid)) return process.StartTime.ToUniversalTime().Ticks == identity; }
        catch (ArgumentException) { return false; }
    }
    sealed class ProcessExit : WaitHandle {
        public ProcessExit(int pid, long identity) {
            SafeWaitHandle = new SafeWaitHandle(OpenProcess(0x101000, false, pid), true);
            if (SafeWaitHandle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            long created, exited, kernel, user;
            Check(GetProcessTimes(SafeWaitHandle.DangerousGetHandle(), out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity)
                throw new InvalidOperationException("Verification owner identity changed");
        }
    }
    // Long slot 0 keeps the original names so older live workers still contend for it.
    const int MaxLongSlots = 16;
    static string SlotName(string name, bool shortCheck) { return SlotName(name, shortCheck, 0); }
    static string SlotName(string name, bool shortCheck, int slot) {
        return shortCheck ? name + "-short" : slot == 0 ? name : name + "-" + slot.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }
    static int LongSlots() {
        int slots;
        return int.TryParse(Environment.GetEnvironmentVariable("HERDR_FACTORY_VERIFICATION_SLOTS"), System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture, out slots) && slots >= 1 && slots <= MaxLongSlots ? slots : 1;
    }
    // Inspect every possible long slot: another process may run with a different configured count.
    static int OwnedSlot(int pid, long identity, string name, bool shortCheck) {
        for (int slot = 0; slot < (shortCheck ? 1 : MaxLongSlots); slot++)
            if (ReadMembership(pid, identity, SlotName(name, shortCheck, slot)) == "owned") return slot;
        return -1;
    }
    static bool OwnsVerificationSlot(int pid, long identity, bool shortCheck) {
        return OwnedSlot(pid, identity, VerificationJob, shortCheck) >= 0
            || OwnedSlot(pid, identity, BridgedVerificationJob, shortCheck) >= 0;
    }
    // Read confirmed occupants without opening or acquiring admission mutexes.
    static int[] SlotMembers(string name) {
        IntPtr job = OpenJobObject(4, false, name);
        if (job == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 2) return new int[0];
            throw new Win32Exception(error);
        }
        try { return JobProcessIds(job); }
        finally { CloseHandle(job); }
    }
    static void ReadVerificationSlotHolders(string[] args) {
        int pid = int.Parse(args[1]); long identity = long.Parse(args[2]); bool shortCheck = bool.Parse(args[3]);
        if (!SameProcess(pid, identity) || OwnsVerificationSlot(pid, identity, true) || OwnsVerificationSlot(pid, identity, false)) return;
        var holders = new SortedSet<int>();
        if (args.Length == 7) {
            string owner = args[4]; int ownerPid = int.Parse(args[5]); long ownerIdentity = long.Parse(args[6]);
            if (Member(owner, ownerPid, ownerIdentity, @"Local\herdr-factory-" + owner) != "owned") return;
            int slot = OwnedSlot(ownerPid, ownerIdentity, VerificationJob, false);
            bool ownerShort = slot < 0;
            if (ownerShort) slot = OwnedSlot(ownerPid, ownerIdentity, VerificationJob, true);
            if (slot >= 0) {
                if (!ownerShort || shortCheck) holders.UnionWith(SlotMembers(SlotName(BridgedVerificationJob, ownerShort, slot)));
                if (SameProcess(pid, identity) && !holders.Contains(pid)) foreach (int holder in holders) Console.WriteLine(holder);
                return;
            }
            if (OwnsVerificationSlot(ownerPid, ownerIdentity, false) || OwnsVerificationSlot(ownerPid, ownerIdentity, true)) return;
        }
        int count = shortCheck ? 1 : LongSlots();
        for (int slot = 0; slot < count; slot++) {
            var members = SlotMembers(SlotName(VerificationJob, shortCheck, slot));
            var bridged = SlotMembers(SlotName(BridgedVerificationJob, shortCheck, slot));
            if (members.Length == 0 && bridged.Length == 0) return;
            holders.UnionWith(members);
            holders.UnionWith(bridged);
        }
        if (SameProcess(pid, identity) && !holders.Contains(pid)) foreach (int holder in holders) Console.WriteLine(holder);
    }
    static void RequireCompatibleSlot(bool shortCheck, bool ownerShort) {
        if (ownerShort && !shortCheck)
            throw new InvalidOperationException("A long verification command cannot inherit a short slot");
    }
    const string ExclusiveCheckGate = @"Global\herdr-factory-exclusive-check-v1-";
    static string ExclusiveRecord(string key) {
        if (!Regex.IsMatch(key, "^[a-f0-9]{64}$")) throw new ArgumentException("Invalid exclusive check key");
        string directory = Path.Combine(Path.GetTempPath(), "herdr-factory-checks"); Directory.CreateDirectory(directory);
        return Path.Combine(directory, "exclusive-" + key + ".owner");
    }
    // A released or abandoned mutex alone does not establish that the previous holder's contained processes stopped.
    static void WaitForRecordedOwner(string record) {
        if (!File.Exists(record)) return;
        var previous = File.ReadAllLines(record); int oldPid; long oldIdentity;
        // A record whose content a power-off lost names no process: nothing is left to wait for.
        if (previous.Length == 0) { File.Delete(record); return; }
        if (previous.Length != 3 || !Regex.IsMatch(previous[0], "^[a-zA-Z0-9-]+$") || !int.TryParse(previous[1], out oldPid) || oldPid <= 0
            || !long.TryParse(previous[2], out oldIdentity) || oldIdentity <= 0) throw new InvalidOperationException("Exclusive check owner is unproven; preserve it for reconciliation");
        while (SameProcess(oldPid, oldIdentity) || Inspect("Local\\herdr-factory-" + previous[0], false) > 0) Thread.Sleep(50);
    }
    static void RecordOwner(string record, string job, int pid, long identity) {
        string temporary = record + "." + Guid.NewGuid().ToString();
        File.WriteAllLines(temporary, new[] { job, pid.ToString(), identity.ToString() });
        if (File.Exists(record)) File.Replace(temporary, record, null); else File.Move(temporary, record);
    }
    // One holder per exclusive project check, across tickets and Developer runs. The owner's contained job
    // (Local\herdr-factory-<job>) must be empty before the next holder starts.
    static void HoldExclusiveCheck(int pid, long identity, string key, string job) {
        string record = ExclusiveRecord(key);
        if (!Regex.IsMatch(job, "^[a-zA-Z0-9-]+$")) throw new ArgumentException("Invalid exclusive check job");
        using (var exit = new ProcessExit(pid, identity))
        using (var gate = new Mutex(false, ExclusiveCheckGate + key)) {
            if (!EnterUntilExit(exit, gate)) return;
            try {
                WaitForRecordedOwner(record);
                RecordOwner(record, job, pid, identity);
                Console.WriteLine("acquired");
                Console.Out.Flush();
                exit.WaitOne();
            } finally { gate.ReleaseMutex(); }
        }
    }
    static void HoldVerificationSlot(string[] args, bool shortCheck) {
        int pid = int.Parse(args[1]); long identity = long.Parse(args[2]);
        using (var exit = new ProcessExit(pid, identity)) {
            bool insideShort = OwnsVerificationSlot(pid, identity, true);
            if (insideShort || OwnsVerificationSlot(pid, identity, false)) {
                RequireCompatibleSlot(shortCheck, insideShort);
                Console.WriteLine("inherited");
                return;
            }
            if (args.Length == 6) {
                string owner = args[3]; int ownerPid = int.Parse(args[4]); long ownerIdentity = long.Parse(args[5]);
                // Core can launch a fixture invocation outside the test process tree.
                // Its watcher stops it on owner exit. Its own global Job Object
                // keeps the next suite out until that physical cleanup settles.
                if (Member(owner, ownerPid, ownerIdentity, @"Local\herdr-factory-" + owner) != "owned")
                    throw new InvalidOperationException("Verification check owner has exited");
                int ownerSlot = OwnedSlot(ownerPid, ownerIdentity, VerificationJob, false);
                if (ownerSlot >= 0) {
                    HoldBridgedVerificationSlot(exit, pid, identity, ownerPid, ownerIdentity, false, ownerSlot);
                    return;
                }
                if (OwnedSlot(ownerPid, ownerIdentity, VerificationJob, true) >= 0) {
                    RequireCompatibleSlot(shortCheck, true);
                    HoldBridgedVerificationSlot(exit, pid, identity, ownerPid, ownerIdentity, true, 0);
                    return;
                }
                if (OwnsVerificationSlot(ownerPid, ownerIdentity, false) || OwnsVerificationSlot(ownerPid, ownerIdentity, true))
                    throw new InvalidOperationException("A verification command cannot cross the Core boundary twice while holding the slot");
            }
            int count = shortCheck ? 1 : LongSlots();
            var gates = new Mutex[count];
            try {
                for (int index = 0; index < count; index++) gates[index] = new Mutex(false, SlotName(VerificationGate, shortCheck, index));
                int slot = EnterAnyUntilExit(exit, gates);
                if (slot < 0) return;
                try {
                    if (!AdmitToSlot(exit, pid, identity, shortCheck, slot)) return;
                    Console.WriteLine("acquired");
                    Console.Out.Flush();
                    exit.WaitOne();
                } finally { gates[slot].ReleaseMutex(); }
            } finally { foreach (var created in gates) if (created != null) created.Dispose(); }
        }
    }
    // Wait for the slot's previous commands, including bridged ones, to stop before joining it.
    static bool AdmitToSlot(ProcessExit exit, int pid, long identity, bool shortCheck, int slot) {
        string job = SlotName(VerificationJob, shortCheck, slot), bridgeJob = SlotName(BridgedVerificationJob, shortCheck, slot);
        using (var bridge = new Mutex(false, SlotName(BridgedVerificationGate, shortCheck, slot))) {
            if (!EnterUntilExit(exit, bridge)) return false;
            try {
                if (!WaitForJobRemoval(exit, job) || !WaitForJobRemoval(exit, bridgeJob)) return false;
                Attach(pid, identity, job);
                return true;
            } finally { bridge.ReleaseMutex(); }
        }
    }
    static void HoldBridgedVerificationSlot(ProcessExit exit, int pid, long identity, int ownerPid, long ownerIdentity, bool shortCheck, int slot) {
        string job = SlotName(BridgedVerificationJob, shortCheck, slot);
        using (var gate = new Mutex(false, SlotName(BridgedVerificationGate, shortCheck, slot))) {
            if (!EnterUntilExit(exit, gate)) return;
            try {
                if (!WaitForJobRemoval(exit, job)) return;
                if (ReadMembership(ownerPid, ownerIdentity, SlotName(VerificationJob, shortCheck, slot)) != "owned")
                    throw new InvalidOperationException("Verification check owner exited before slot admission");
                Attach(pid, identity, job);
                Console.WriteLine("inherited");
                Console.Out.Flush();
                exit.WaitOne();
            } finally { gate.ReleaseMutex(); }
        }
    }
    // Returns the acquired gate's index, or -1 when the owner exits first.
    static int EnterAnyUntilExit(ProcessExit exit, Mutex[] gates) {
        var handles = new WaitHandle[gates.Length + 1];
        handles[0] = exit;
        Array.Copy(gates, 0, handles, 1, gates.Length);
        try { return WaitHandle.WaitAny(handles) - 1; }
        catch (AbandonedMutexException abandoned) { return abandoned.MutexIndex - 1; }
    }
    static bool EnterUntilExit(ProcessExit exit, Mutex gate) {
        try { return WaitHandle.WaitAny(new WaitHandle[] { exit, gate }) == 1; }
        catch (AbandonedMutexException) { return true; }
    }
    static bool WaitForJobRemoval(ProcessExit exit, string job) {
        while (Inspect(job, false) >= 0) if (exit.WaitOne(50)) return false;
        return !exit.WaitOne(0);
    }
    static int RunCheck(string[] args) {
        string key = args[1], cwd = args[2], executable = args[3];
        if (!Regex.IsMatch(key, "^[a-f0-9]{64}$") || !Directory.Exists(cwd)) throw new ArgumentException("Invalid serialized check workspace");
        string directory = Path.Combine(Path.GetTempPath(), "herdr-factory-checks"); Directory.CreateDirectory(directory);
        string record = Path.Combine(directory, key + ".owner");
        // An exclusive project check is held by this contained check itself, until its job's processes stop.
        string exclusive = Environment.GetEnvironmentVariable("HERDR_FACTORY_EXCLUSIVE_CHECK");
        string exclusiveRecord = string.IsNullOrEmpty(exclusive) ? null : ExclusiveRecord(exclusive);
        using (var exclusiveGate = exclusiveRecord == null ? null : new Mutex(false, ExclusiveCheckGate + exclusive))
        using (var mutex = new Mutex(false, "Local\\herdr-check-" + key)) {
            if (exclusiveGate != null) {
                // Wait only while the requesting wrapper lives: a request whose wrapper is gone never launches its command.
                var requester = (Environment.GetEnvironmentVariable("HERDR_FACTORY_EXCLUSIVE_OWNER") ?? "").Split('|');
                int requesterPid; long requesterIdentity;
                if (requester.Length != 2 || !int.TryParse(requester[0], out requesterPid) || !long.TryParse(requester[1], out requesterIdentity))
                    throw new ArgumentException("Exclusive check requester identity is missing");
                using (var requesterExit = new ProcessExit(requesterPid, requesterIdentity)) {
                    if (!EnterUntilExit(requesterExit, exclusiveGate)) {
                        Console.Error.WriteLine("Exclusive check requester exited before admission; the command was not launched.");
                        return 1;
                    }
                }
            }
            try { mutex.WaitOne(); } catch (AbandonedMutexException) { /* Reconcile physical owners below. */ }
            try {
                if (File.Exists(record)) {
                    var previous = File.ReadAllLines(record); Guid oldId; int oldPid; long oldIdentity;
                    if (previous.Length == 0) File.Delete(record);
                    else {
                    if (previous.Length != 3 || !Guid.TryParse(previous[0], out oldId) || !int.TryParse(previous[1], out oldPid) || oldPid <= 0
                        || !long.TryParse(previous[2], out oldIdentity) || oldIdentity <= 0) throw new InvalidOperationException("Serialized check owner is unproven; preserve it for reconciliation");
                    // A released/abandoned mutex alone does not establish descendant shutdown.
                    while (SameProcess(oldPid, oldIdentity) || Inspect("Local\\herdr-factory-" + oldId, false) > 0) Thread.Sleep(50);
                    }
                }
                string id = Guid.NewGuid().ToString(); int pid = Process.GetCurrentProcess().Id;
                long identity = Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks;
                Attach(pid, identity, "Local\\herdr-factory-" + id);
                if (exclusiveRecord != null) { WaitForRecordedOwner(exclusiveRecord); RecordOwner(exclusiveRecord, id, pid, identity); }
                string temporary = record + "." + id;
                File.WriteAllLines(temporary, new[] { id, pid.ToString(), identity.ToString() });
                if (File.Exists(record)) File.Replace(temporary, record, null); else File.Move(temporary, record);
                var quoted = new StringBuilder(); for (int i = 4; i < args.Length; i++) { if (i > 4) quoted.Append(' '); quoted.Append(Quote(args[i])); }
                var start = new ProcessStartInfo(executable, quoted.ToString()) { WorkingDirectory = cwd, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
                RestrictProjectGitEnvironment(start);
                start.EnvironmentVariables["HERDR_FACTORY_CHECK_OWNER"] = id + "|" + pid + "|" + identity;
                using (var child = new Process { StartInfo = start }) {
                    child.Start();
                    var output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
                    var errors = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
                    child.WaitForExit(); System.Threading.Tasks.Task.WaitAll(output, errors); return child.ExitCode;
                }
            } finally { mutex.ReleaseMutex(); if (exclusiveGate != null) exclusiveGate.ReleaseMutex(); }
        }
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr value, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool K32GetProcessMemoryInfo(IntPtr process, out ProcessMemoryCounters memory, uint size);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInformation information);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, uint count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string name, uint access, uint share, ref SecurityAttributes security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetFilePointerEx(IntPtr file, long distance, out long position, uint method);
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int length; public IntPtr descriptor; public bool inherit; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public int cb; public IntPtr reserved, desktop, title; public int x, y, xSize, ySize, xCountChars, yCountChars, fillAttribute, flags;
        public short showWindow, reserved2Length; public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo startup; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessMemoryCounters {
        public uint size, faults;
        public UIntPtr peakWorkingSet, workingSet, peakPagedPool, pagedPool, peakNonPagedPool, nonPagedPool, pageFile, peakPageFile;
    }

    static void ObserveWorkerExit(int pid, long identity, string receipt) {
        using (var exit = new ProcessExit(pid, identity))
        using (var writer = new StreamWriter(new FileStream(receipt, FileMode.Create, FileAccess.Write, FileShare.Read | FileShare.Delete))) {
            var handle = exit.SafeWaitHandle.DangerousGetHandle();
            writer.WriteLine(pid + "|" + identity);
            writer.Flush();
            Console.WriteLine("ready");
            Console.Out.Flush();
            exit.WaitOne();
            uint code;
            long created, ended, kernel, user;
            ProcessMemoryCounters memory;
            string exitCode = GetExitCodeProcess(handle, out code) ? code.ToString() : "";
            string peak = K32GetProcessMemoryInfo(handle, out memory, (uint)Marshal.SizeOf(typeof(ProcessMemoryCounters)))
                ? memory.peakWorkingSet.ToUInt64().ToString() : "";
            string uptime = GetProcessTimes(handle, out created, out ended, out kernel, out user) && ended >= created
                ? ((ended - created) / TimeSpan.TicksPerMillisecond).ToString() : "";
            writer.WriteLine(exitCode + "|" + peak + "|" + uptime);
        }
    }

    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minimumWorkingSet, maximumWorkingSet;
        public uint activeProcessLimit;
        public UIntPtr affinity;
        public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic;
        public ulong readOperations, writeOperations, otherOperations, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    static void Check(bool success) { if (!success) throw new Win32Exception(Marshal.GetLastWin32Error()); }

    static void LaunchContained(string[] args) {
        string id=args[1], cwd=args[2], executable=args[3], log=args[4], receipt=args[5];
        if(args[6]!="--")throw new ArgumentException("Contained launch arguments are malformed");
        if (!Regex.IsMatch(id,"^[a-zA-Z0-9-]+$") || !Directory.Exists(cwd) || !File.Exists(executable)) throw new ArgumentException("Invalid contained launch request");
        string name="Local\\herdr-factory-"+id;
        IntPtr job=IntPtr.Zero, output=IntPtr.Zero, input=IntPtr.Zero, attributes=IntPtr.Zero, handleList=IntPtr.Zero; ProcessInformation info=new ProcessInformation(); bool created=false,jobCreated=false;
        try {
            if(File.Exists(receipt))throw new InvalidOperationException("Contained launch receipt already exists");
            SecurityAttributes security=new SecurityAttributes(); security.length=Marshal.SizeOf(typeof(SecurityAttributes)); security.inherit=true;
            Directory.CreateDirectory(Path.GetDirectoryName(log));
            output=CreateFile(log,0x00000004,0x00000003,ref security,4,0x00000080,IntPtr.Zero);
            if(output==new IntPtr(-1))throw new Win32Exception(Marshal.GetLastWin32Error());
            input=CreateFile("NUL",0x80000000,0x00000003,ref security,3,0,IntPtr.Zero);
            if(input==new IntPtr(-1))throw new Win32Exception(Marshal.GetLastWin32Error());
            long position; Check(SetFilePointerEx(output,0,out position,2));
            StartupInfoEx startup=new StartupInfoEx(); startup.startup.cb=Marshal.SizeOf(typeof(StartupInfoEx)); startup.startup.flags=0x100;
            startup.startup.input=input; startup.startup.output=output; startup.startup.error=output;
            // Do not let the product retain the helper's transport pipes: the parent
            // waits for this helper's identity receipt before tracking the server.
            IntPtr helperOut=GetStdHandle(-11),helperErr=GetStdHandle(-12);
            if(helperOut!=IntPtr.Zero&&helperOut!=new IntPtr(-1))Check(SetHandleInformation(helperOut,1,0));
            if(helperErr!=IntPtr.Zero&&helperErr!=new IntPtr(-1))Check(SetHandleInformation(helperErr,1,0));
            StringBuilder command=new StringBuilder(Quote(executable));
            for(int i=7;i<args.Length;i++)command.Append(' ').Append(Quote(args[i]));
            IntPtr attributeSize=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref attributeSize);
            attributes=Marshal.AllocHGlobal(attributeSize);Check(InitializeProcThreadAttributeList(attributes,1,0,ref attributeSize));startup.attributes=attributes;
            handleList=Marshal.AllocHGlobal(IntPtr.Size*2);Marshal.WriteIntPtr(handleList,0,input);Marshal.WriteIntPtr(handleList,IntPtr.Size,output);
            Check(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x00020002),handleList,new IntPtr(IntPtr.Size*2),IntPtr.Zero,IntPtr.Zero));
            Check(CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,true,0x00000004|0x08000000|0x00080000,IntPtr.Zero,cwd,ref startup,out info));created=true;
            long createdAt,exited,kernel,user; Check(GetProcessTimes(info.process,out createdAt,out exited,out kernel,out user));
            job=CreateJobObject(IntPtr.Zero,name);int error=Marshal.GetLastWin32Error();if(job==IntPtr.Zero)throw new Win32Exception(error);
            if(error==183)throw new InvalidOperationException("Contained Glassbox job already exists");
            jobCreated=true;
            ExtendedLimits limits=new ExtendedLimits();limits.basic.flags=0x2000;int size=Marshal.SizeOf(typeof(ExtendedLimits));IntPtr buffer=Marshal.AllocHGlobal(size);
            try{Marshal.StructureToPtr(limits,buffer,false);Check(SetInformationJobObject(job,9,buffer,(uint)size));}finally{Marshal.FreeHGlobal(buffer);}
            Check(AssignProcessToJobObject(job,info.process));IntPtr childJob;Check(DuplicateHandle(GetCurrentProcess(),job,info.process,out childJob,0,false,2));
            File.WriteAllText(receipt,"{\"version\":1,\"id\":\""+id+"\",\"pid\":"+info.pid+",\"identity\":\""+DateTime.FromFileTimeUtc(createdAt).Ticks+"\",\"job\":\""+id+"\"}");
            if(ResumeThread(info.thread)==0xffffffff)throw new Win32Exception(Marshal.GetLastWin32Error());
            Console.WriteLine(info.pid+"|"+DateTime.FromFileTimeUtc(createdAt).Ticks);Console.Out.Flush();
        } catch {
            if(job!=IntPtr.Zero&&jobCreated)TerminateJobObject(job,1);
            if(created&&WaitForSingleObject(info.process,0)!=0)TerminateProcess(info.process,1);
            if(created)WaitForSingleObject(info.process,5000);
            throw;
        } finally {
            if(info.thread!=IntPtr.Zero)CloseHandle(info.thread);if(info.process!=IntPtr.Zero)CloseHandle(info.process);
            if(job!=IntPtr.Zero)CloseHandle(job);if(output!=IntPtr.Zero&&output!=new IntPtr(-1))CloseHandle(output);
            if(input!=IntPtr.Zero&&input!=new IntPtr(-1))CloseHandle(input);
            if(attributes!=IntPtr.Zero){DeleteProcThreadAttributeList(attributes);Marshal.FreeHGlobal(attributes);}
            if(handleList!=IntPtr.Zero)Marshal.FreeHGlobal(handleList);
        }
    }

    // Hold the exact process object through identity validation and termination.
    // A PID's descendants are not evidence of Factory ownership.
    public static string StopOwnedProcess(int pid, long identity) {
        IntPtr process = OpenProcess(0x101001, false, pid); // query, terminate, synchronize
        if (process == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 87) return "absent";
            throw new Win32Exception(error);
        }
        try {
            long created, exited, kernel, user;
            Check(GetProcessTimes(process, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity) return "foreign";
            if (WaitForSingleObject(process, 0) == 0) return "stopped";
            if (!TerminateProcess(process, 1)) {
                int error = Marshal.GetLastWin32Error();
                if (WaitForSingleObject(process, 0) != 0) throw new Win32Exception(error);
            }
            uint waited = WaitForSingleObject(process, 5000);
            if (waited == 0) return "stopped";
            if (waited == 0xffffffff) throw new Win32Exception(Marshal.GetLastWin32Error());
            throw new InvalidOperationException("The recorded process did not stop");
        } finally { CloseHandle(process); }
    }


    static int[] JobProcessIds(IntPtr job) {
        for (int capacity = 32; capacity <= 4096; capacity *= 2) {
            int size = 8 + capacity * IntPtr.Size;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try {
                if (!QueryInformationJobObject(job, 3, buffer, (uint)size, IntPtr.Zero)) {
                    int error = Marshal.GetLastWin32Error();
                    if (error == 234) continue; // ERROR_MORE_DATA
                    throw new Win32Exception(error);
                }
                int count = Marshal.ReadInt32(buffer, 4);
                if (count < 0 || count > capacity || count != Marshal.ReadInt32(buffer))
                    throw new InvalidOperationException("Incomplete job member list");
                var ids = new int[count];
                for (int i = 0; i < count; i++) ids[i] = checked((int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64());
                return ids;
            } finally { Marshal.FreeHGlobal(buffer); }
        }
        throw new InvalidOperationException("Too many processes to verify job membership");
    }

    static long CreationTicks(IntPtr process) {
        long created, exited, kernel, user;
        Check(GetProcessTimes(process, out created, out exited, out kernel, out user));
        return DateTime.FromFileTimeUtc(created).Ticks;
    }

    static bool TestOwnerGone(int pid, long identity) {
        if (pid <= 0 || identity <= 0) throw new ArgumentException("Incomplete test job owner");
        IntPtr process = OpenProcess(0x101000, false, pid);
        if (process == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 87) return true;
            throw new Win32Exception(error);
        }
        try {
            if (CreationTicks(process) != identity) return true;
            uint state = WaitForSingleObject(process, 0);
            if (state == 0) return true;
            if (state == 258) return false;
            throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { CloseHandle(process); }
    }

    static List<TestServiceObservation> TestJob(string id, int anchorPid, long anchorIdentity,
            Dictionary<int, long> expected, int ownerPid, long ownerIdentity) {
        Guid parsed;
        if (!Guid.TryParseExact(id, "D", out parsed) || anchorPid <= 0 || anchorIdentity <= 0)
            throw new ArgumentException("Incomplete test job binding");
        var records = new List<TestServiceObservation>();
        IntPtr job = OpenJobObject(4, false, "Local\\herdr-factory-" + id);
        if (job == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 2) return records;
            throw new Win32Exception(error);
        }
        var members = new Dictionary<int, IntPtr>();
        try {
            var ids = new HashSet<int>(JobProcessIds(job));
            if (ids.Count == 0) return records;
            if (!ids.Contains(anchorPid) || (expected != null && !ids.SetEquals(expected.Keys)))
                throw new InvalidOperationException("Recorded test job membership changed");
            foreach (int pid in ids) {
                try {
                    IntPtr process = OpenProcess(expected == null ? 0x101410u : 0x101001u, false, pid);
                    Check(process != IntPtr.Zero);
                    members.Add(pid, process);
                    long identity = CreationTicks(process);
                    if (identity <= 0 || (pid == anchorPid && identity != anchorIdentity) ||
                        (expected != null && identity != expected[pid]))
                        throw new InvalidOperationException("Recorded test job member creation time changed");
                    bool contained;
                    Check(IsProcessInJob(process, job, out contained));
                    if (!contained || WaitForSingleObject(process, 0) != 258)
                        throw new InvalidOperationException("Test job membership could not be verified");
                    if (expected == null) records.Add(ReadTestJobProcess(process, pid, identity));
                } catch (Exception error) {
                    throw new InvalidOperationException("Test job member PID " + pid + ": " + error.Message);
                }
            }
            if (expected != null && !TestOwnerGone(ownerPid, ownerIdentity)) throw new InvalidOperationException("Test job owner is still alive");
            if (!ids.SetEquals(JobProcessIds(job))) throw new InvalidOperationException("Test job members changed during verification");
            if (expected != null) {
                // Stop only the exact, verified process handles. Leave the anchor until last.
                foreach (var member in members) if (member.Key != anchorPid) StopTestMember(member.Value);
                foreach (int pid in JobProcessIds(job)) if (pid != anchorPid && !members.ContainsKey(pid))
                    throw new InvalidOperationException("An unverified process joined the test job");
                StopTestMember(members[anchorPid]);
            }
            return records;
        } finally {
            foreach (var process in members.Values) CloseHandle(process);
            CloseHandle(job);
        }
    }

    static TestServiceObservation ReadTestJobProcess(IntPtr process, int pid, long identity) {
        int length = 32768;
        var image = new StringBuilder(length);
        Check(QueryFullProcessImageName(process, 0, image, ref length));
        string name = Path.GetFileName(image.ToString()).ToLowerInvariant();
        string[] args = null;
        if (name == "node.exe" || name == "temporal.exe") {
            int width;
            var parameters = TestProcessParameters(process, out width);
            args = parameters == null ? null : TestProcessArguments(process, parameters, width);
            if (args == null) throw new InvalidOperationException("Test job member command line is unreadable");
        }
        return new TestServiceObservation { pid = pid, identity = identity.ToString(), name = name, args = args };
    }

    static void StopTestMember(IntPtr process) {
        if (!TerminateProcess(process, 1)) {
            int error = Marshal.GetLastWin32Error();
            if (WaitForSingleObject(process, 0) != 0) throw new Win32Exception(error);
        }
        if (WaitForSingleObject(process, 5000) != 0) throw new InvalidOperationException("Verified test job member did not stop");
    }

    static string Member(string id, int pid, long identity, string memberJob) {
        if (!Regex.IsMatch(id, "^[a-zA-Z0-9-]+$") || memberJob != "Local\\herdr-factory-" + id) throw new ArgumentException("Invalid invocation job");
        return ReadMembership(pid, identity, memberJob);
    }

    static string WakeBinding(int pid) { return @"Local\crucible-superagent-wake-" + pid; }
    static string WakeJob(Guid run) { return @"Local\herdr-factory-" + run.ToString("D"); }

    // The wake root owns this kernel record. It vanishes on exit and works across state directories.
    static void BindSuperagentWake(string id, int pid, long identity) {
        Guid run = Guid.ParseExact(id, "D");
        IntPtr process = OpenProcess(0x1040, false, pid); // query, duplicate handle
        if (process == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            long created, exited, kernel, user;
            Check(GetProcessTimes(process, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity || ReadMembership(pid, identity, WakeJob(run)) != "owned")
                throw new InvalidOperationException("The superagent wake root changed");
            using (var binding = MemoryMappedFile.CreateNew(WakeBinding(pid), 24))
            using (var writer = new BinaryWriter(binding.CreateViewStream())) {
                writer.Write(identity);
                writer.Write(run.ToByteArray());
                writer.Flush();
                IntPtr owned;
                Check(DuplicateHandle(GetCurrentProcess(), binding.SafeMemoryMappedFileHandle.DangerousGetHandle(), process, out owned, 0, false, 2));
            }
        } finally { CloseHandle(process); }
    }

    static string SuperagentWakeMembership(int pid) {
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            bool contained;
            Check(IsProcessInJob(process, IntPtr.Zero, out contained));
            if (!contained) return "no";
            var parents = ProcessParents();
            foreach (int root in parents.Keys) {
                string membership = RecordedWakeMembership(process, root);
                if (membership == "yes") return "yes";
                // A damaged marker can only restrict a process with a live chain to its wake root.
                if (membership == "unknown" && HasLiveAncestor(parents, pid, LiveCreationTime(pid), root, LiveCreationTime(root)))
                    return "marked";
            }
            return "no";
        } finally { CloseHandle(process); }
    }

    // Live chat CLI processes (Claude Code, Codex, Copilot CLI) above pid, nearest first, as "pid identity" pairs joined by
    // commas, or "none". The walk stops at an exited or reused parent, so a detached process has no chat CLI ancestor.
    static string ChatCliAncestors(int pid) {
        var parents = ProcessParents();
        long created = LiveCreationTime(pid);
        if (created == 0) throw new InvalidOperationException("The process is not running");
        var found = new List<string>();
        var seen = new HashSet<int>();
        var culture = System.Globalization.CultureInfo.InvariantCulture;
        for (int child = pid; ;) {
            int parent;
            if (!seen.Add(child) || !parents.TryGetValue(child, out parent) || parent <= 0) break;
            long parentCreated = LiveCreationTime(parent);
            // Windows retains the original parent PID, even after it has been reused.
            if (parentCreated == 0 || parentCreated > created) break;
            if (IsChatCli(parent, parentCreated)) found.Add(parent.ToString(culture) + " " + parentCreated.ToString(culture));
            child = parent;
            created = parentCreated;
        }
        return found.Count == 0 ? "none" : String.Join(",", found.ToArray());
    }

    // A chat CLI the owner can connect: the native claude.exe (or a versions\<version>.exe build of it), codex.exe or
    // copilot.exe, or Node or Bun running one of their npm packages (#772, #779).
    // The Claude desktop app is also claude.exe; its own process is not a Claude Code session.
    static bool IsChatCli(int pid, long identity) {
        string path;
        IntPtr process = OpenProcess(0x101000, false, pid); // Query limited information and synchronize.
        if (process == IntPtr.Zero) return false;
        try {
            if (CreationTicks(process) != identity) return false;
            int length = 32768;
            var image = new StringBuilder(length);
            if (!QueryFullProcessImageName(process, 0, image, ref length)) return false;
            path = image.ToString();
        } finally { CloseHandle(process); }
        const RegexOptions options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        string name = Path.GetFileName(path);
        // The desktop app counts only when it runs the npm package as Node.
        bool desktop = Regex.IsMatch(path, @"[\\/](?:AnthropicClaude[\\/]app-[^\\/]+|WindowsApps[\\/]Claude_[^\\/]+[\\/]app)[\\/]claude\.exe$", options);
        if (!desktop && (Regex.IsMatch(name, @"^(?:claude|codex|copilot)\.exe$", options) || Regex.IsMatch(path, @"[\\/]claude[\\/]versions[\\/][^\\/]+$", options)))
            return true;
        bool runtime = desktop || String.Equals(name, "node.exe", StringComparison.OrdinalIgnoreCase) || String.Equals(name, "bun.exe", StringComparison.OrdinalIgnoreCase);
        process = OpenProcess(0x101410, false, pid); // Query information, read memory, synchronize.
        if (process == IntPtr.Zero) return false;
        try {
            if (CreationTicks(process) != identity) return false;
            int width;
            var parameters = TestProcessParameters(process, out width);
            string commandLine = parameters == null ? null : TestProcessCommandLine(process, parameters, width);
            if (commandLine == null) return false;
            if (!desktop && Regex.IsMatch(commandLine, @"^\s*(?:""(?:[^""]*[\\/])?(?:claude|codex|copilot)(?:\.exe)?""|(?:[^\s""]*[\\/])?(?:claude|codex|copilot)(?:\.exe)?)(?=\s|$)", options)) return true;
            return runtime && Regex.IsMatch(commandLine, @"[\\/](?:@anthropic-ai[\\/]claude-code|@openai[\\/]codex|@github[\\/]copilot)[\\/]", options);
        } finally { CloseHandle(process); }
    }

    // The words a chat CLI process was started with, as a JSON list (#1063).
    static void WriteChatCommandLine(int pid, long identity) {
        IntPtr process = OpenProcess(0x101410, false, pid); // Query information, read memory, synchronize.
        try {
            if (process == IntPtr.Zero || CreationTicks(process) != identity) throw new InvalidOperationException("The chat CLI process is not running");
            int width;
            var parameters = TestProcessParameters(process, out width);
            var words = parameters == null ? null : CommandLineWords(TestProcessCommandLine(process, parameters, width));
            if (words == null) throw new InvalidOperationException("The chat CLI's command line could not be read");
            new DataContractJsonSerializer(typeof(List<string>)).WriteObject(Console.OpenStandardOutput(), words);
        } finally { CloseHandle(process); }
    }

    static string RecordedWakeMembership(IntPtr process, int root) {
        try {
            long identity;
            Guid run;
            using (var binding = MemoryMappedFile.OpenExisting(WakeBinding(root), MemoryMappedFileRights.Read))
            using (var reader = new BinaryReader(binding.CreateViewStream(0, 24, MemoryMappedFileAccess.Read))) {
                identity = reader.ReadInt64();
                run = new Guid(reader.ReadBytes(16));
            }
            string jobName = WakeJob(run);
            if (ReadMembership(root, identity, jobName) != "owned") return "unknown";
            IntPtr job = OpenJobObject(4, false, jobName);
            if (job == IntPtr.Zero) return "unknown";
            try {
                bool contained;
                Check(IsProcessInJob(process, job, out contained));
                return contained ? "yes" : "no";
            } finally { CloseHandle(job); }
        } catch (FileNotFoundException) { return "no"; }
        catch (ArgumentException) { return "unknown"; }
        catch (UnauthorizedAccessException) { return "unknown"; }
        catch (IOException) { return "unknown"; }
        catch (Win32Exception) { return "unknown"; }
    }
    static string ReadMembership(int pid, long identity, string memberJob) {
        IntPtr process = OpenProcess(0x101000, false, pid);
        if (process == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 87) return "absent";
            throw new Win32Exception(error);
        }
        IntPtr job = IntPtr.Zero;
        try {
            long created, exited, kernel, user;
            Check(GetProcessTimes(process, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity) return "foreign";
            job = OpenJobObject(4, false, memberJob);
            if (job == IntPtr.Zero) {
                int error = Marshal.GetLastWin32Error();
                if (error == 2) {
                    uint missingJobState = WaitForSingleObject(process, 0);
                    if (missingJobState == 0) return "exited";
                    if (missingJobState != 258) throw new Win32Exception(Marshal.GetLastWin32Error());
                    return "unowned";
                }
                throw new Win32Exception(error);
            }
            bool contained;
            if (!IsProcessInJob(process, job, out contained)) {
                int error = Marshal.GetLastWin32Error();
                if (WaitForSingleObject(process, 0) == 0) return "exited";
                throw new Win32Exception(error);
            }
            uint state = WaitForSingleObject(process, 0);
            if (state == 0) return "exited";
            if (state != 258) throw new Win32Exception(Marshal.GetLastWin32Error());
            return contained ? "owned" : "unowned";
        } finally {
            if (job != IntPtr.Zero) CloseHandle(job);
            CloseHandle(process);
        }
    }

    // Core and the check can belong to different existing Windows job trees.
    // Hold the exact owner process handle; stop only the verified invocation job
    // when that owner exits. Never hold an invocation-job handle while waiting:
    // doing so would defeat its normal kill-on-last-close worker cleanup.
    static void WatchCheck(string id, int ownerPid, long ownerIdentity, string memberJob, int pid, long identity) {
        Guid parsed;
        if (!Guid.TryParse(id, out parsed) || ownerPid <= 0 || ownerIdentity <= 0 || pid <= 0 || identity <= 0)
            throw new ArgumentException("Invalid check owner binding");
        if (!Regex.IsMatch(memberJob, "^Local\\\\herdr-factory-[a-zA-Z0-9-]+$")) throw new ArgumentException("Invalid invocation job");
        IntPtr job = OpenJobObject(4, false, "Local\\herdr-factory-" + id);
        if (job == IntPtr.Zero) throw new InvalidOperationException("Check owner containment is unavailable");
        IntPtr owner = IntPtr.Zero, member = IntPtr.Zero;
        try {
            owner = OpenProcess(0x101400, false, ownerPid);
            member = OpenProcess(0x101400, false, pid);
            if (owner == IntPtr.Zero || member == IntPtr.Zero) throw new InvalidOperationException("Check owner or member is unavailable");
            long created, exited, kernel, user; bool contained;
            Check(GetProcessTimes(owner, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != ownerIdentity || !SameProcess(ownerPid, ownerIdentity))
                throw new InvalidOperationException("Check owner identity changed");
            Check(IsProcessInJob(owner, job, out contained));
            if (!contained) throw new InvalidOperationException("Check owner is outside its recorded containment");
            Check(GetProcessTimes(member, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity) throw new InvalidOperationException("Check member identity changed");
            CloseHandle(job); job = OpenJobObject(4, false, memberJob);
            if (job == IntPtr.Zero) throw new InvalidOperationException("Invocation containment is unavailable");
            Check(IsProcessInJob(member, job, out contained));
            if (!contained) throw new InvalidOperationException("Invocation is outside its recorded containment");
            CloseHandle(job); job = IntPtr.Zero;
            if (WaitForSingleObject(owner, 0) != 258) throw new InvalidOperationException("Check owner already exited");
            Console.WriteLine("ready"); Console.Out.Flush();
            uint waited = WaitForSingleObject(owner, 0xffffffff);
            if (waited != 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (WaitForSingleObject(member, 0) == 0) return;
            job = OpenJobObject(12, false, memberJob);
            if (job == IntPtr.Zero) return;
            Check(IsProcessInJob(member, job, out contained));
            if (!contained) throw new InvalidOperationException("Invocation membership changed");
            Check(TerminateJobObject(job, 1));
        } finally {
            if (member != IntPtr.Zero) CloseHandle(member);
            if (owner != IntPtr.Zero) CloseHandle(owner);
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }

    public static void Attach(int pid, long identity, string name) {
        IntPtr process = OpenProcess(0x1141, false, pid);
        if (process == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr job = IntPtr.Zero;
        try {
            long created, exited, kernel, user;
            Check(GetProcessTimes(process, out created, out exited, out kernel, out user));
            if (DateTime.FromFileTimeUtc(created).Ticks != identity) throw new InvalidOperationException("Worker process identity changed");
            job = CreateJobObject(IntPtr.Zero, name);
            int error = Marshal.GetLastWin32Error();
            if (job == IntPtr.Zero) throw new Win32Exception(error);
            if (error == 183) throw new InvalidOperationException("Worker job already exists");
            var limits = new ExtendedLimits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
            int size = Marshal.SizeOf(typeof(ExtendedLimits));
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try {
                Marshal.StructureToPtr(limits, buffer, false);
                Check(SetInformationJobObject(job, 9, buffer, (uint)size));
            } finally { Marshal.FreeHGlobal(buffer); }
            Check(AssignProcessToJobObject(job, process));
            IntPtr ownedHandle;
            Check(DuplicateHandle(GetCurrentProcess(), job, process, out ownedHandle, 0, false, 2));
        } finally {
            if (job != IntPtr.Zero) CloseHandle(job);
            CloseHandle(process);
        }
    }

    // -1 means the named kernel object no longer exists. With an established
    // kill-on-close attachment, absence also proves the contained tree is gone.
    public static int Inspect(string name, bool terminate) {
        IntPtr job = OpenJobObject(terminate ? 12u : 4u, false, name);
        if (job == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 2) return -1;
            throw new Win32Exception(error);
        }
        try {
            if (terminate) Check(TerminateJobObject(job, 1));
            IntPtr buffer = Marshal.AllocHGlobal(48);
            try {
                Check(QueryInformationJobObject(job, 1, buffer, 48, IntPtr.Zero));
                return Marshal.ReadInt32(buffer, 40);
            } finally { Marshal.FreeHGlobal(buffer); }
        } finally { CloseHandle(job); }
    }
}
