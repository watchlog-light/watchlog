// SPDX-License-Identifier: AGPL-3.0-only
// What a program's last lines say about why it stopped (ADR-338): one table of fixed patterns,
// and the reading of a run's end around them. A line is data from the monitored system (ADR-129):
// it is matched and dropped. Only a code and facts from a short allow-list leave this file (a
// port, a path, a variable's name, a host, a table), checked and cut short; never the line, a
// value or a password.
//
// Every pattern has a run of a real program in test/fixtures/log-lines/, recorded by
// deploy/test/failures/record-logs.mjs. To add one: a case there, its recording, then the line
// here. Pure functions.
import { isCalm, isErrorLine, isManagerLine, isSource, isTrailer } from '@watchlog/cause-words';

export interface Line {
  ts: string | null;
  text: string;
}

export const LOG_CODES = [
  'port_in_use',
  'permission_denied',
  'auth_failed',
  'schema_missing',
  'file_missing',
  'env_missing',
  'config_invalid',
  'tls_error',
  'fd_exhausted',
  'heap_exhausted',
  'connect_timeout',
  // These only help other rules: what it calls refuses it, its disk is full or doesn't write.
  'refused',
  'no_space',
  'io_error',
  // systemd's own line, not the program's: config_missing reads it (ADR-340).
  'env_file_missing',
] as const;
export type LogCode = (typeof LOG_CODES)[number];
/** Those that are causes of their own (rules/last-lines.ts). */
export const LAST_LINE_CODES = LOG_CODES.filter(
  (c): c is Exclude<LogCode, 'refused' | 'no_space' | 'io_error' | 'env_file_missing'> =>
    c !== 'refused' && c !== 'no_space' && c !== 'io_error' && c !== 'env_file_missing',
);

/** The only facts that may be kept. */
export interface LogFacts {
  port?: number;
  path?: string;
  /** The line of the configuration file. */
  line?: number;
  /** An environment variable's name. */
  name?: string;
  host?: string;
  table?: string;
  column?: string;
  database?: string;
  /** A module, class or shared library. */
  module?: string;
  /** What refuses the login: postgres, mysql or redis. */
  app?: string;
  /** Why a certificate isn't accepted. */
  why?: 'expired' | 'early' | 'authority' | 'name';
  heap?: 'node' | 'java' | 'php';
  limitBytes?: number;
  /** 1: the file system is read-only. */
  readOnly?: number;
}

export interface LogFinding {
  code: LogCode;
  facts: LogFacts;
  /** It is the run's last error, and the process ended right after it. */
  last: boolean;
}

/** The process ended this soon after the line, when the line is why. */
export const ENDED_WITHIN_MS = 10_000;

// ---- The facts, each with its own shape; what doesn't fit is left out.

/** A long run of letters and digits in a path may be a token: such a path is never kept. */
const TOKEN = /(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{24,}/;

// A path without the name of the person whose home directory it is in (ADR-345): /home/jane/app is
// kept with *** for jane. Also macOS's /Users, and homes on a mounted disk (/data/home/jane).
// `/root` names nobody.
const HOME = /^((?:\/(?:data|export|mnt|nfs|srv|usr|var))?\/(?:home|homes|Users)\/)[^/]+/;
export const maskHome = (path: string): string => path.replace(HOME, '$1***');

export function pathFact(v: string | undefined): string | undefined {
  if (!v || v.length > 120 || !/^\/[\w./@+-]+$/.test(v) || TOKEN.test(v)) return undefined;
  return maskHome(v);
}
function portFact(v: string | undefined): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : undefined;
}
function hostFact(v: string | undefined): string | undefined {
  const h = v?.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || h.length > 100 || !/^[\w.:-]+$/.test(h) || TOKEN.test(h)) return undefined;
  return /^(0\.0\.0\.0|::|\*)$/.test(h) ? undefined : h;
}
const word = (re: RegExp, max: number) => (v: string | undefined) =>
  v && v.length <= max && re.test(v) && !TOKEN.test(v) ? v : undefined;
const nameFact = word(/^[A-Z][A-Z0-9_]+$/, 64);
const tableFact = word(/^[\w$.-]+$/, 64);
const moduleWord = word(/^[\w@./:+-]+$/, 80);
const moduleFact = (v: string | undefined) => (v?.startsWith('/') ? pathFact(v) : moduleWord(v));

/** Leaves the facts that are missing out. */
const facts = (f: LogFacts): LogFacts =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as LogFacts;

/** `host:port`, `[::1]:80`, `:::8080`, `('0.0.0.0', 8000)`, `port=8443`. */
function address(raw: string): { host?: string; port?: number } {
  // Python names the C file a TLS error comes from.
  const text = raw.replace(/\(_ssl\.c:\d+\)/g, '');
  const m =
    /host='([^']+)', port=(\d+)/.exec(text) ??
    /at "([^"]+)"(?: \([\d.:a-f]+\))?, port (\d+)/.exec(text) ??
    /\('([^']*)', (\d+)\)/.exec(text) ??
    /(?:https?:\/\/)(\[[\da-f:]+\]|[\w.-]+):(\d+)/.exec(text) ??
    /(?:^|[\s(])(\[[\da-f:]+\]|::|\*|(?=[\w.-]*[A-Za-z.])[\w.-]*|):(\d{1,5})(?=$|[\s:,);])/.exec(
      text,
    ) ??
    /(?:to|connect to) ([\w.-]+) port (\d+)/.exec(text);
  if (m) return { host: hostFact(m[1]), port: portFact(m[2]) };
  return { port: portFact(/\bport (\d+)\b/i.exec(text)?.[1]) };
}

/** The path the line names: in quotes, else the first that stands alone. */
function path(text: string): string | undefined {
  return pathFact(
    /['"](\/[^'"]+)['"]/.exec(text)?.[1] ??
      /(?:^|[\s:(])(\/[\w./@+-]*[\w+-])(?=$|[\s:,);])/.exec(text)?.[1],
  );
}

// ---- The table.

interface Context {
  lines: readonly Line[];
  i: number;
}
interface Pattern {
  code: LogCode;
  /** The facts when the line says it (an empty object when it names none); null otherwise. */
  match(text: string, at: Context): LogFacts | null;
}

const said =
  (re: RegExp, f: (text: string, m: RegExpExecArray, at: Context) => LogFacts = () => ({})) =>
  (text: string, at: Context) => {
    const m = re.exec(text);
    return m ? facts(f(text, m, at)) : null;
  };

const near = (at: Context, from: number, to: number) =>
  at.lines.slice(Math.max(0, at.i + from), at.i + to + 1).map((l) => l.text);

/** The word a "config not found" is about: the file read just before has it as its name. */
const THING = /^(?:\S+: )?(config(?:uration)?|settings)(?: file)? (?:was )?not found\.?$/i;

/** The first that fits wins: the narrower come first. */
export const PATTERNS: Pattern[] = [
  // Too many files open in this process. The kernel's limit on file watchers says EMFILE as well.
  {
    code: 'fd_exhausted',
    match: (t) =>
      /\bwatch(er|ers)?\b|inotify|fsnotify/i.test(t)
        ? null
        : /\bEMFILE\b|too many open files|No file descriptors available/i.test(t)
          ? {}
          : null,
  },
  // Its own heap, not the container's memory limit.
  {
    code: 'heap_exhausted',
    match: said(/JavaScript heap out of memory/, () => ({ heap: 'node' })),
  },
  {
    code: 'heap_exhausted',
    match: said(/java\.lang\.OutOfMemoryError: (Java heap space|GC overhead limit)/, () => ({
      heap: 'java',
    })),
  },
  {
    code: 'heap_exhausted',
    match: said(/Allowed memory size of (\d+) bytes exhausted/, (_, m) => ({
      heap: 'php',
      limitBytes: Number(m[1]),
    })),
  },
  {
    code: 'no_space',
    match: (t) =>
      /watch/i.test(t)
        ? null
        : /\bENOSPC\b|No space left on device/i.test(t)
          ? facts({ path: path(t) })
          : null,
  },
  // The disk itself fails: a read or a write that the kernel gives up on.
  // Alpine's C library says "I/O error", as do HTTP clients of a call: only as the whole reason.
  {
    code: 'io_error',
    match: (t) =>
      /\bEIO\b|\[Errno 5\]|Input\/output error|: I\/O error$/i.test(t)
        ? facts({ path: path(t) })
        : null,
  },
  // A port somebody else listens on. A Unix socket's file left behind has no port.
  {
    code: 'port_in_use',
    match: (t, at) => {
      if (/\bunix\b|\.sock\b/i.test(t)) return null;
      if (/^Port (\d+) is in use by another program/.test(t))
        return facts({ port: portFact(/\d+/.exec(t)?.[0]) });
      if (!/\bEADDRINUSE\b|address (already )?in use/i.test(t)) return null;
      // PostgreSQL names the port on the line after.
      const port = address(t).port ?? address(near(at, 1, 1)[0] ?? '').port;
      return facts({ port });
    },
  },
  // Redis says why on the line before.
  {
    code: 'port_in_use',
    match: (t, at) => {
      const m = /Failed listening on port (\d+)/.exec(t);
      return m && /address (already )?in use/i.test(near(at, -1, -1)[0] ?? '')
        ? facts({ port: portFact(m[1]) })
        : null;
    },
  },
  // A login that a database refuses. A right it lacks inside the database is something else.
  {
    code: 'auth_failed',
    match: said(/password authentication failed for user/, (t) => {
      const { host, port } = address(t);
      return { app: 'postgres', host, port };
    }),
  },
  {
    code: 'auth_failed',
    match: (t) =>
      /Access denied for user '[^']*'@'[^']*' \(using password: /.test(t) ? { app: 'mysql' } : null,
  },
  {
    code: 'auth_failed',
    match: said(
      /\bWRONGPASS\b|\bNOAUTH\b|invalid username-password pair|HELLO must be called with the client already authenticated/,
      () => ({ app: 'redis' }),
    ),
  },
  // What a query names and the database doesn't have.
  {
    code: 'schema_missing',
    match: said(/relation "([^"]+)" does not exist/, (_, m) => ({ table: tableFact(m[1]) })),
  },
  {
    code: 'schema_missing',
    match: said(/column "?([\w$.]+)"? does not exist/, (_, m) => ({ column: tableFact(m[1]) })),
  },
  {
    code: 'schema_missing',
    match: said(/database "([^"]+)" does not exist/, (_, m) => ({ database: tableFact(m[1]) })),
  },
  {
    code: 'schema_missing',
    match: said(/Table '(?:[^'.]+\.)?([^']+)' doesn't exist/, (_, m) => ({
      table: tableFact(m[1]),
    })),
  },
  {
    code: 'schema_missing',
    match: said(/no such table: (\S+)/, (_, m) => ({ table: tableFact(m[1]) })),
  },
  // The certificate of what it calls.
  {
    code: 'tls_error',
    match: (t) => {
      // Go says "has expired or is not yet valid" for both, then which of the two times it is.
      const why =
        /certificate is not yet valid|\bCERT_NOT_YET_VALID\b|not yet valid: current time \S+ is before|CertificateNotYetValidException/i.test(
          t,
        )
          ? ('early' as const)
          : /certificate has expired|\bCERT_HAS_EXPIRED\b/i.test(t)
            ? ('expired' as const)
            : /self[- ]signed certificate|signed by unknown authority|unable to get (local )?issuer certificate|unable to verify the first certificate|unable to find valid certification path/i.test(
                  t,
                )
              ? ('authority' as const)
              : /does not match certificate's altnames|Hostname mismatch|certificate is not valid for|certificate is valid for .*, not |doesn't match/i.test(
                    t,
                  ) && /certificate/i.test(t)
                ? ('name' as const)
                : null;
      if (!why) return null;
      const { host, port } = address(t);
      return facts({
        why,
        host: host ?? hostFact(/altnames: Host: ([\w.-]+)/.exec(t)?.[1]),
        port: host ? port : undefined,
      });
    },
  },
  // What it calls doesn't answer at all. A slow answer (a read's timeout) is something else.
  {
    code: 'connect_timeout',
    match: (t) =>
      /\bETIMEDOUT\b|Connection timed out|Operation timed out|dial tcp \S+ i\/o timeout|Connect timed out|ConnectTimeoutError|ConnectionTimeout: connection timeout/i.test(
        t,
      ) && !/\bread\b|ReadTimeout/i.test(t)
        ? facts(address(t))
        : null,
  },
  {
    code: 'refused',
    match: (t) =>
      /\bECONNREFUSED\b|connection refused|Connection to \S+ refused|curl: \(7\) Failed to connect/i.test(
        t,
      )
        ? facts(address(t))
        : null,
  },
  // A file, a module or a library it needs. A Unix socket that isn't there is a server that isn't.
  {
    code: 'file_missing',
    match: said(/Error loading shared library ([^:\s]+): No such file/, (_, m) => ({
      module: moduleFact(m[1]),
    })),
  },
  {
    code: 'file_missing',
    match: said(/error while loading shared libraries: ([^:\s]+):/, (_, m) => ({
      module: moduleFact(m[1]),
    })),
  },
  {
    code: 'file_missing',
    match: said(/Cannot find module '([^']+)'|No module named '([^']+)'/, (_, m) => {
      const v = m[1] ?? m[2];
      return v?.startsWith('/') ? { path: pathFact(v) } : { module: moduleFact(v) };
    }),
  },
  {
    code: 'file_missing',
    match: said(/ClassNotFoundException: ([\w.$]+)|find or load main class ([\w.$]+)/, (_, m) => ({
      module: moduleFact(m[1] ?? m[2]),
    })),
  },
  {
    code: 'file_missing',
    match: (t) =>
      /\bENOENT\b|No such file or directory|NoSuchFileException|Failed opening required|Could not open input file|Unable to access jarfile/i.test(
        t,
      ) && !/\bsocket\b|\.sock\b|\.s\.PGSQL|\bspawn\b/i.test(t)
        ? ((p) => (p ? { path: p } : null))(path(t))
        : null,
  },
  // "config not found" alone names no file. The file is named only when the program said, on the
  // line right before, that it was reading a file of that very name.
  {
    code: 'file_missing',
    match(t, at) {
      const m = THING.exec(t);
      if (!m) return null;
      const read = /\b(?:reading|loading|opening|using|parsing) ['"]?(\/[\w./@+-]*[\w+-])/i.exec(
        near(at, -1, -1)[0] ?? '',
      )?.[1];
      const stem = read?.split('/').at(-1)?.split('.')[0]?.toLowerCase();
      const same = stem && m[1]!.toLowerCase().startsWith(stem) && stem.length >= 4;
      return facts({ path: same ? pathFact(read) : undefined });
    },
  },
  // A variable it wants, by its name only.
  {
    code: 'env_missing',
    match: said(
      /\b([A-Z][A-Z0-9_]+)(?: environment variable)? (?:is not set|is required|must be set)\b|(?:^|: )([A-Z][A-Z0-9_]+): (?:(?:unbound|\*\*\*) variable|(?:parameter|\*\*\*) (?:not set|null or not set))|required key ([A-Z][A-Z0-9_]+) missing value/,
      (_, m) => ({ name: nameFact(m.slice(1).find(Boolean)) }),
    ),
  },
  {
    code: 'env_missing',
    match: (t, at) => {
      const m = /^KeyError: '([A-Z][A-Z0-9_]+)'$/.exec(t);
      return m && near(at, -8, -1).some((l) => /^\s+File "(<frozen os>|.*\/os\.py)"/.test(l))
        ? facts({ name: nameFact(m[1]) })
        : null;
    },
  },
  // The database images say what they need on the lines after.
  {
    code: 'env_missing',
    match: (t, at) =>
      /Database is uninitialized and (superuser )?password (option )?is not specified/.test(t)
        ? facts({
            name: near(at, 1, 3)
              .map((l) => nameFact(/\b([A-Z_]+_PASSWORD)\b/.exec(l)?.[1]))
              .find(Boolean),
          })
        : null,
  },
  // A right it lacks on a file, or a port below 1024. Never a database's or SSH's own refusal.
  {
    code: 'permission_denied',
    match: (t) => {
      const readOnly = /\bEROFS\b|read-only file system/i.test(t);
      if (!readOnly && !/\bEACCES\b|permission denied|AccessDeniedException/i.test(t)) return null;
      if (/permission denied (for|\()|publickey|please try again/i.test(t)) return null;
      const p = path(t);
      return facts({
        path: p,
        port: p ? undefined : address(t).port,
        readOnly: readOnly ? 1 : undefined,
      });
    },
  },
  // Its configuration doesn't parse, or has a setting it doesn't know.
  {
    code: 'config_invalid',
    match: said(
      /\[emerg\] (?!host not found|bind\(\)|open\(\)|mkdir\(\)|cannot load).* in (\/\S+):(\d+)$/,
      (_, m) => ({ path: pathFact(m[1]), line: Number(m[2]) }),
    ),
  },
  {
    code: 'config_invalid',
    match: said(/syntax error in file "([^"]+)" line (\d+)/, (_, m) => ({
      path: pathFact(m[1]),
      line: Number(m[2]),
    })),
  },
  {
    code: 'config_invalid',
    match: said(
      /unrecognized configuration parameter|\bunknown variable '|Unresolved Configuration\(s\) Detected/,
    ),
  },
  {
    code: 'config_invalid',
    match: (t, at) => {
      if (!/^Bad directive or wrong number of arguments/.test(t)) return null;
      const line = near(at, -3, -1)
        .map((l) => /^Reading the configuration file, at line (\d+)/.exec(l)?.[1])
        .find(Boolean);
      return facts({ line: line ? Number(line) : undefined });
    },
  },
  // YAML, only when the file it read is named.
  {
    code: 'config_invalid',
    match: (t, at) => {
      if (/^YAMLException: /.test(t.replace(/^\W*/, ''))) {
        const m = /in "([^"]+)" \((\d+):\d+\)/.exec(t);
        return m ? facts({ path: pathFact(m[1]), line: Number(m[2]) }) : null;
      }
      if (/^yaml\.\w+\.\w+Error: /.test(t)) {
        const m = near(at, 1, 4)
          .map((l) => /^\s+in "([^"]+)", line (\d+)/.exec(l))
          .filter((x) => !!x)
          .at(-1);
        return m ? facts({ path: pathFact(m[1]), line: Number(m[2]) }) : null;
      }
      const m = /(\/[\w./@+-]+\.ya?ml): yaml: line (\d+):/.exec(t);
      return m ? facts({ path: pathFact(m[1]), line: Number(m[2]) }) : null;
    },
  },
];

/** What one line says, by the table; null when no pattern fits. */
export function matchLine(
  lines: readonly Line[],
  i: number,
): { code: LogCode; facts: LogFacts } | null {
  const text = lines[i]!.text // eslint-disable-next-line no-control-regex -- a log line's colours
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\\"/g, '"')
    .trim();
  for (const p of PATTERNS) {
    const f = p.match(text, { lines, i });
    if (f) return { code: p.code, facts: f };
  }
  return null;
}

/** The program says itself that it goes on, or only warns. */
const GOES_ON =
  /\b(retry(ing)?|will retry|using defaults?|falling back|fallback|ignor(ed|ing)|skipp(ed|ing)|optional|continuing)\b|\bWARN(ING)?\b|\[warn\]/i;
const DIRECT = /^The above exception was the direct cause of the following exception:$/;
const DURING = /^During handling of the above exception, another exception occurred:$/;

const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

const EXITED = /: (Main|Control) process exited|: Failed with result|: Deactivated/;

/**
 * The lines of the run that ended: up to its end (a container's log holds the runs after it as
 * well), and from its start where systemd's journal says it.
 */
export function endedRun(lines: readonly Line[], ended: string | null): Line[] {
  const end = ms(ended);
  let to = lines.length;
  if (!Number.isNaN(end)) while (to > 0 && ms(lines[to - 1]!.ts) > end + 1000) to--;
  for (let i = to - 1; i >= 0; i--)
    if (EXITED.test(lines[i]!.text)) {
      to = i + 1;
      break;
    }
  let from = 0;
  for (let i = to - 2; i >= 0; i--)
    if (/^(Started|Starting) \S+\.service\b/.test(lines[i]!.text.trim())) {
      from = i;
      break;
    }
  return lines.slice(from, to);
}

/** A service's journal says itself when its last run ended, and with which code. */
export function journalEnd(lines: readonly Line[]): { at: string; exitCode: number } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const m = /: (?:Main|Control) process exited, code=(\w+), status=(\d+)/.exec(l.text);
    // Killed by a signal: the shell's way, as every other exit code here (128 and the signal).
    if (m && l.ts) return { at: l.ts, exitCode: Number(m[2]) + (m[1] === 'exited' ? 0 : 128) };
  }
  return null;
}

/**
 * When systemd's newest try to start the unit failed because an environment file its unit file
 * names isn't there, by systemd's own line in the unit's journal; null when it didn't, or when a
 * later try got further. The line doesn't name the file, and the agent doesn't ask (ADR-340).
 */
export function envFileMissing(lines: readonly Line[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const { ts, text } = lines[i]!;
    if (/^Started \S+\.service\b|\.service: (Main|Control) process exited,/.test(text)) return null;
    if (/^\S+\.service: Failed to load environment files: No such file or directory$/.test(text))
      return ts;
  }
  return null;
}

/** Java's "Caused by:" often names less than the error it was wrapped in: what that one names. */
function above(lines: readonly Line[], i: number, code: LogCode): LogFacts {
  if (!/^Caused by: /.test(lines[i]!.text)) return {};
  for (let j = i - 1; j >= 0; j--) {
    if (isTrailer(lines[j]!.text)) continue;
    const m = matchLine(lines, j);
    return m?.code === code ? m.facts : {};
  }
  return {};
}

/**
 * Why a run ended, by its last lines: from the end up, the first error that the table knows,
 * while nothing between it and the end is an error of its own. `ended` is when the process ended;
 * without it (or without the line's time) the line is no proof (`last` false).
 */
export function readEnd(all: readonly Line[], ended: string | null): LogFinding | null {
  const lines = endedRun(all, ended);
  let last = true;
  /** An error the table doesn't know was met: only the one it was raised from may still count. */
  let inside = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const text = lines[i]!.text.trim();
    if (DIRECT.test(text)) {
      inside = false;
      continue;
    }
    if (DURING.test(text)) {
      if (inside) last = false;
      inside = false;
      continue;
    }
    if (isManagerLine(text) || isTrailer(lines[i]!.text) || isSource(lines, i)) continue;
    const m = matchLine(lines, i);
    if (m && !inside && !(isCalm(lines[i]!.text) && !isErrorLine(lines[i]!.text))) {
      // The runtime's own end of the message has its time, when the line itself has none.
      let k = i;
      while (!lines[k]!.ts && k + 1 < lines.length && isTrailer(lines[k + 1]!.text)) k++;
      const at = ms(lines[k]!.ts);
      const end = ms(ended);
      const soon = end - at <= ENDED_WITHIN_MS && at <= end + 1000;
      return {
        code: m.code,
        facts: { ...above(lines, i, m.code), ...m.facts },
        last: last && soon && !GOES_ON.test(text),
      };
    }
    if (inside) return null;
    if (isCalm(lines[i]!.text)) continue;
    if (isErrorLine(lines[i]!.text)) {
      // Java prints the cause last: what is above it is the same failure.
      if (!/^(Caused by|\[cause\]): /.test(text)) inside = true;
      continue;
    }
    last = false;
  }
  return null;
}
