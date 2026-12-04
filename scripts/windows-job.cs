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
            if (args.Length >= 4 && args[0] == "check") return RunCheck(args);
            if (args.Length == 2 && args[0] == "checkout-lock") { HoldCheckoutLock(args[1]); return 0; }
            if (args.Length == 5 && args[0] == "remove-directory" ||
                args.Length == 8 && args[0] == "guarded-worktree-remove") return RunDirectoryOperation(args);
            if (args.Length == 5 && args[0] == "exclusive-check") { HoldExclusiveCheck(int.Parse(args[1]), long.Parse(args[2]), args[3], args[4]); return 0; }
            if (args.Length >= 7 && args[0] == "launch-contained") { LaunchContained(args); return 0; }
            if (args.Length == 7 && args[0] == "watch-check") { WatchCheck(args[1], int.Parse(args[2]), long.Parse(args[3]), args[4], int.Parse(args[5]), long.Parse(args[6])); return 0; }
            if (args.Length == 3 && args[0] == "stop-owned") { Console.WriteLine(StopOwnedProcess(int.Parse(args[1]), long.Parse(args[2]))); return 0; }
            if (args.Length == 5 && args[0] == "member") { Console.WriteLine(Member(args[1], int.Parse(args[2]), long.Parse(args[3]), args[4])); return 0; }
            if (args.Length == 4 && args[0] == "lease-caller") { Console.WriteLine(LeaseCaller(int.Parse(args[1]), int.Parse(args[2]), int.Parse(args[3]))); return 0; }
            if (args.Length == 2 && args[0] == "live-identity") {
                var created = LiveCreationTime(int.Parse(args[1]));
                Console.WriteLine(created == 0 ? "absent" : created.ToString(System.Globalization.CultureInfo.InvariantCulture));
                return 0;
            }
            if (args.Length == 4 && args[0] == "bind-superagent-wake") { BindSuperagentWake(args[1], int.Parse(args[2]), long.Parse(args[3])); return 0; }
            if (args.Length == 2 && args[0] == "in-superagent-wake") { Console.WriteLine(SuperagentWakeMembership(int.Parse(args[1]))); return 0; }
            if (args.Length == 1 && args[0] == "scope") { Console.WriteLine(LocalJobScope()); return 0; }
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

    static string LeaseCaller(int command, int caller, int target) {
        var parents = new Dictionary<int, int>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            Check(Process32First(snapshot, ref entry));
            do { parents[entry.Pid] = entry.ParentPid; } while (Process32Next(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }

        int parent;
        long callerCreated = LiveCreationTime(caller), targetCreated = LiveCreationTime(target);
        if (!parents.TryGetValue(command, out parent) || parent != caller || callerCreated == 0 || callerCreated > LiveCreationTime(command) || targetCreated == 0)
            return "unrelated";
        var seen = new HashSet<int>();
        long childCreated = targetCreated;
        for (int child = target; child != caller; child = parent) {
            if (!seen.Add(child) || !parents.TryGetValue(child, out parent) || parent <= 0) return "unrelated";
            long parentCreated = parent == caller ? callerCreated : LiveCreationTime(parent);
            // Windows retains the original parent PID, even after it has been reused.
            if (parentCreated == 0 || parentCreated > childCreated) return "unrelated";
            childCreated = parentCreated;
        }
        return targetCreated.ToString(System.Globalization.CultureInfo.InvariantCulture);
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
    static void CheckCheckoutRegistration(string repo, string expected) {
        var start = new ProcessStartInfo("git.exe", "-c core.longpaths=true worktree list --porcelain -z") {
            WorkingDirectory = repo, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = new UTF8Encoding(false, true)
        };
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
        var held = new List<SafeFileHandle>();
        try {
            var parent = OpenDirectoryEntry(args[3], ListDirectory | ReadAttributes, ShareRead);
            held.Add(parent);
            var origin = ReadDirectoryEntry(parent);
            RequirePlainDirectory(origin);
            if (origin.Identity != args[4]) throw new IOException("Cleanup boundary changed ownership");
            for (int index = 0; index < parts.Length - 1; index++) {
                parent = OpenDirectoryChild(parent, parts[index], ListDirectory | ReadAttributes, ShareRead);
                held.Add(parent);
                RequirePlainDirectory(ReadDirectoryEntry(parent));
            }
            bool protect = args[0] == "guarded-worktree-remove";
            var manifest = args[0] == "remove-checkout" ? ReadManifest(args[7]) : null;
            using (var root = OpenDirectoryChild(parent, parts[parts.Length - 1], ListDirectory | ReadAttributes | (protect ? 0 : DeleteAccess), ShareRead)) {
                var entry = ReadDirectoryEntry(root);
                RequirePlainDirectory(entry);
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
                else bytes = RemoveDirectoryEntry(root, entry, manifest);
                Console.WriteLine((checkout ? "ok " : "") + bytes);
            }
            return 0;
        } catch (Win32Exception error) {
            if (checkout && (error.NativeErrorCode == 2 || error.NativeErrorCode == 3 || error.NativeErrorCode == 145))
                throw new IOException(ChangedDuringCleanup, error);
            throw;
        } finally { foreach (var parent in held) parent.Dispose(); }
    }
    static int RunGuardedGitRemoval(string repo, string checkout, bool locked) {
        var start = new ProcessStartInfo("git.exe", "-c core.longpaths=true worktree remove --force " +
            (locked ? "--force " : "") + "-- " + Quote(checkout)) {
            WorkingDirectory = repo, UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true
        };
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
    static List<CleanupChild> DirectoryChildren(SafeFileHandle directory) {
        // FILE_ID_BOTH_DIR_INFO. Enumerate through the already-verified directory handle.
        const int bufferSize = 64 * 1024;
        var buffer = Marshal.AllocHGlobal(bufferSize);
        var children = new List<CleanupChild>();
        try {
            while (GetFileInformationByHandleEx(directory, 10, buffer, bufferSize)) {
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
    static long RemoveDirectoryEntry(SafeFileHandle handle, FileInformation entry,
        Dictionary<string, string> manifest = null, string prefix = "") {
        const uint kind = DirectoryAttribute | ReparseAttribute;
        long bytes = 0;
        if ((entry.Attributes & kind) == DirectoryAttribute) {
            RequirePlainDirectory(ReadDirectoryEntry(handle));
            var children = DirectoryChildren(handle);
            // Keep Git metadata available until every other path has been removed.
            var git = children.Find(child => child.Name.Equals(".git", StringComparison.OrdinalIgnoreCase));
            if (git != null) { children.Remove(git); children.Add(git); }
            if (manifest != null)
                foreach (var child in children)
                    if (!manifest.ContainsKey(prefix + child.Name)) throw new IOException(ChangedDuringCleanup);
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
                    bytes += RemoveDirectoryEntry(opened, current, manifest, key + "/");
                }
            }
        } else if ((entry.Attributes & kind) == 0) bytes = ((long)entry.SizeHigh << 32) | entry.SizeLow;
        DeleteDirectoryEntry(handle, entry);
        return bytes;
    }
    static void DeleteDirectoryEntry(SafeFileHandle handle, FileInformation entry) {
        const uint kind = DirectoryAttribute | ReparseAttribute;
        var final = ReadDirectoryEntry(handle);
        if (final.Identity != entry.Identity || (final.Attributes & kind) != (entry.Attributes & kind))
            throw new IOException("Cleanup entry changed before deletion");
        uint disposition = 0x1 | 0x2 | 0x10; // Delete, POSIX semantics, ignore read-only attribute.
        Check(SetFileInformationByHandle(handle, 21, ref disposition, sizeof(uint)));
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
                    if (previous.Length != 3 || !Guid.TryParse(previous[0], out oldId) || !int.TryParse(previous[1], out oldPid) || oldPid <= 0
                        || !long.TryParse(previous[2], out oldIdentity) || oldIdentity <= 0) throw new InvalidOperationException("Serialized check owner is unproven; preserve it for reconciliation");
                    // A released/abandoned mutex alone does not establish descendant shutdown.
                    while (SameProcess(oldPid, oldIdentity) || Inspect("Local\\herdr-factory-" + oldId, false) > 0) Thread.Sleep(50);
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
        if (process == IntPtr.Zero) return "unknown";
        try {
            bool contained;
            Check(IsProcessInJob(process, IntPtr.Zero, out contained));
            if (!contained) return "no";
            foreach (var root in Process.GetProcesses()) using (root) {
                long identity;
                Guid run;
                try {
                    using (var binding = MemoryMappedFile.OpenExisting(WakeBinding(root.Id), MemoryMappedFileRights.Read))
                    using (var reader = new BinaryReader(binding.CreateViewStream(0, 24, MemoryMappedFileAccess.Read))) {
                        identity = reader.ReadInt64();
                        run = new Guid(reader.ReadBytes(16));
                    }
                } catch (FileNotFoundException) { continue; }
                string jobName = WakeJob(run);
                if (ReadMembership(root.Id, identity, jobName) != "owned") return "unknown";
                IntPtr job = OpenJobObject(4, false, jobName);
                if (job == IntPtr.Zero) return "unknown";
                try {
                    Check(IsProcessInJob(process, job, out contained));
                    if (contained) return "yes";
                } finally { CloseHandle(job); }
            }
            return "no";
        } catch (Exception) {
            // An unreadable marker or job cannot establish owner authority.
            return "unknown";
        } finally { CloseHandle(process); }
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
