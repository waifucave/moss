// Loaded once by the acceptance harness thread sampler. No command lines,
// paths or environment contents are sampled. Process private bytes are the
// private commitment; working sets can count shared pages more than once.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Globalization;
using System.Text;

public static class PairMemory {
  [StructLayout(LayoutKind.Sequential)]
  struct Perf {
    public uint size;
    public UIntPtr commit, limit, peak, total, available, cache, kernel, paged, nonpaged, page;
    public uint handles, processes, threads;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public uint size, usage, id;
    public UIntPtr heap;
    public uint module, threads, parent;
    public int priority;
    public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
  }
  [DllImport("psapi.dll")] static extern bool GetPerformanceInfo(out Perf p, uint n);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint kind, uint id);
  [DllImport("kernel32.dll")] static extern bool Process32FirstW(IntPtr h, ref Entry e);
  [DllImport("kernel32.dll")] static extern bool Process32NextW(IntPtr h, ref Entry e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static Dictionary<int,int> Parents() {
    var ids = new Dictionary<int,int>();
    IntPtr h = CreateToolhelp32Snapshot(2, 0);
    if (h == new IntPtr(-1)) throw new InvalidOperationException("snapshot");
    try {
      Entry e = new Entry();
      e.size = (uint)Marshal.SizeOf(typeof(Entry));
      if (!Process32FirstW(h, ref e)) throw new InvalidOperationException("process list");
      do { ids[(int)e.id] = (int)e.parent; } while (Process32NextW(h, ref e));
    } finally { CloseHandle(h); }
    return ids;
  }
  static bool Under(int id, int root, Dictionary<int,int> parents, HashSet<int> owned) {
    for (int i = 0; i < 64 && id > 0; ++i) {
      if (id == root || owned.Contains(id)) return true;
      if (!parents.TryGetValue(id, out id)) break;
    }
    return false;
  }
  static PerformanceCounter Counter(string family, string name, string instance) {
    try { return new PerformanceCounter(family, name, instance, true); } catch { return null; }
  }
  static readonly PerformanceCounter reads = Counter("Memory","Page Reads/sec","");
  static readonly PerformanceCounter pages = Counter("Memory","Pages Input/sec","");
  static readonly PerformanceCounter disk = Counter("PhysicalDisk","Avg. Disk sec/Transfer","_Total");
  static string Value(PerformanceCounter c, int scale) {
    try { return (c.NextValue()*scale).ToString("F2", CultureInfo.InvariantCulture); } catch { return "-1"; }
  }
  public static string Read(int root, int monitor, int[] engines) {
    var parents = Parents();
    int wrapper;
    parents.TryGetValue(root, out wrapper);
    var ids = new HashSet<int>(engines);
    var owned = new HashSet<int>();
    var processes = Process.GetProcesses();
    foreach (var proc in processes) {
      try {
        string name = proc.ProcessName.ToLowerInvariant();
        if (name.StartsWith("moss-") || name == "srt-win") owned.Add(proc.Id);
      } catch { }
    }
    var ws = new long[6];
    var commit = new long[6];
    var counts = new int[6];
    int missed = 0;
    foreach (var proc in processes) {
      using (proc) {
        try {
          int id = proc.Id;
          string name = proc.ProcessName.ToLowerInvariant();
          int group;
          if (id == monitor) group = 4;
          else if (id == root || (id == wrapper && name == "bun")) group = 0;
          else if (ids.Contains(id)) group = 1;
          else if (name == "electron" || name == "moss" || name == "moss code") group = 2;
          else if (Under(id, root, parents, owned)) group = 3;
          else group = 5;
          long w = proc.WorkingSet64, c = proc.PrivateMemorySize64;
          ws[group] += w; commit[group] += c; counts[group]++;
        } catch { missed++; }
      }
    }
    Perf p;
    if (!GetPerformanceInfo(out p,(uint)Marshal.SizeOf(typeof(Perf)))) throw new InvalidOperationException("system memory");
    ulong bytes = p.page.ToUInt64();
    var row = new StringBuilder(DateTime.UtcNow.ToString("o"));
    foreach (var n in new [] {p.total,p.available,p.commit,p.limit,p.peak}) row.Append(",").Append(n.ToUInt64()*bytes/1048576);
    foreach (int i in new [] {0,1,2,3,4,5}) row.Append(",").Append(counts[i]).Append(",").Append(ws[i]/1024).Append(",").Append(commit[i]/1024);
    return row.Append(",").Append(missed).Append(",").Append(Value(reads,1)).Append(",").Append(Value(pages,1)).Append(",").Append(Value(disk,1000)).ToString();
  }
}
