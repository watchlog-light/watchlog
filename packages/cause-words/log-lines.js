// SPDX-License-Identifier: AGPL-3.0-only
// What a program wrote last before it stopped (ADR-338): one place that tells an error line from
// a stack frame, a log level, or the service manager's own words. The dashboard's card, the alert
// page, MCP and "Copy as text" show the line it picks, and the backend's log patterns read the
// same lines. A line is data from the monitored system: nothing here acts on what it says.

// eslint-disable-next-line no-control-regex -- a log line's colours
const COLOURS = /\u001b\[[0-9;]*m/g;
/** What the usual loggers write before their message: a time, a process, a level. */
const BEFORE = [
  // Redis: "1:M 27 Dec 2026 09:41:48.334 # "
  /^\d+:[A-Z] \d+ \w{3} \d{4} [\d:.]+ [#*.-] /,
  // PHP's server: "[Sun Dec 27 09:41:39 2026] "
  /^\[\w{3} \w{3} +\d+ [\d:]+ \d{4}\] /,
  /^\[?(\d{4}[-/]\d\d[-/]\d\d(T| +))?\d{1,2}:\d\d:\d\d([.,]\d+)?( ?(Z|[A-Z]{3,4}|[+-]\d\d:?\d\d))?\]?[:,]?\s+/,
  // PostgreSQL's and gunicorn's process, MySQL's thread, code and part.
  /^\[\d+\] /,
  /^\d+ (?=\[(ERROR|System|Warning)\])/,
  /^(\[cause\]|Caused by): /,
  /^(\[(error|err|fatal|panic|critical|emerg)\]:?|((PHP )?Fatal error|error|err|fatal|panic|critical|emerg|LOG):)\s+/i,
  /^(\[(MY-\d+|Server|InnoDB)\] )+/,
];
/** A line whose own level says that it is no error. */
const CALM =
  /^\W*(\S+\s+){0,3}\[?(INFO|DEBUG|TRACE|NOTICE|LOG)\b|\[(System|Note)\]|"level":\s*("(info|debug|trace)"|[1-3]0\b)|\blevel=(info|debug|trace)\b/i;
const WORDS =
  /\b(errors?|err|fatal|panic|critical|emerg|exception|fail(ed|ure|s)?|cannot|can['’]t|could not|couldn['’]t|unable|not found|missing|denied|refused|no such|not set|unbound|invalid|illegal|exhausted|out of memory|timed out|timeout|unexpected|unknown|undefined|unhandled|in use|does(n['’]t| not) exist|abort(ed|ing)?|too many|read-only|expired|self-signed|unresolved|bad directive|no space left)\b/i;
/** bash's unbound variable, once the agent has hidden the word after a secret's name. */
const HIDDEN = /: \*\*\* variable$/;
/** KeyError, java.net.BindException, EADDRINUSE. */
const NAMED = /[A-Za-z](Error|Exception)\b|\bE[A-Z]{4,}\b/;

/**
 * Lines nobody's program wrote: systemd's own about the unit, in its journal beside the program's,
 * and what the kubelet answers in place of a log that is gone.
 */
export function isManagerLine(text) {
  return (
    /^\S+\.(service|socket|mount|timer|scope): (Main process|Control process|Failed|Scheduled|Start |Deactivated|Succeeded|Consumed|Killing|State |Stopping|Watchdog|A process|Unit |Found left-over|Triggering|Service |Changed|Got |Current command|Referenced|Will not)/.test(
      text,
    ) ||
    /^(unable to retrieve container logs for \w+:\/\/|failed to try resolving symlinks in path ")/.test(
      text,
    ) ||
    /^(Started|Stopped|Starting|Stopping|Reloading|Reloaded|Failed to start) \S+\.service\b/.test(
      text,
    )
  );
}

/**
 * Indented lines that say something of their own: the cause Node.js prints inside an error, an
 * address a Go client tried, another program's dated line inside an entrypoint's.
 */
const INSIDE = /^\s+(\[cause\]: |\S+:\d+ \(\S+\): |\d{4}-\d\d-\d\d[T ])/;
const TRAILER =
  /^(at |\.\.\. \d+ (more|common frames)|Node\.js v\d|goroutine \d|exit status \d+$|created by |[\w./*()]+\(.*\)$|\[signal |npm (ERR!|error|notice)|Emitted '\w+' event|node:\w|<anonymous_script>:\d|\/\S+:\d+$|#\d+ |Stack trace:|Require stack:|- \/|[}\])]+;?,?$|\^+$|LINE \d+:|Traceback \(most recent call last\):|\[SQL: |\(Background on this error|For further information visit|More details here: |curl failed to verify|establish a secure connection|how to fix it, please|Exiting\b|Aborting\b|Shutting down\b|Stopping\b|error Command failed|<--- .* --->$|\[\d+:0x|\d+: 0x[\da-f]+ |----- |-+\^$|>>> '|thrown in )/i;
/** What a program adds after the error that ends it: it couldn't go on. */
const CONSEQUENCE =
  /could not create listen socket|could not create any TCP\/IP sockets|still could not bind\(\)|Can't connect to \('|database system is shut down|\[Server\] (Aborting|The designated data directory)|contains errors$|Error relocating \/|Module Configuration detected without|Hint: |HINT: |DETAIL: |CONTEXT: |STATEMENT: /;

/** Lines that follow an error and say nothing more about it: frames, properties, the runtime's end. */
export function isTrailer(raw) {
  const text = raw.replace(COLOURS, '').replace(BEFORE[0], '');
  if (!text.trim()) return true;
  if (/^\s/.test(text)) return !INSIDE.test(text);
  return TRAILER.test(text) || CONSEQUENCE.test(text);
}

/** A line of the program's own source, which some runtimes print above the error. */
export function isSource(lines, i) {
  return /^\s*[~^]+\s*$/.test(lines[i + 1]?.text ?? '');
}

/** A line whose own level says that it is no error. */
export const isCalm = (raw) => CALM.test(raw.replace(COLOURS, ''));

/** Whether a line reads like an error. */
export function isErrorLine(raw) {
  const text = raw.replace(COLOURS, '');
  return !CALM.test(text) && (WORDS.test(text) || NAMED.test(text) || HIDDEN.test(text));
}

/** A JSON log line's own message and error, as one text; null for any other line. */
function fromJson(text) {
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try {
    const o = JSON.parse(text);
    const pick = (...keys) => {
      for (const k of keys) {
        const v = o[k];
        if (typeof v === 'string' && v) return v;
        if (v && typeof v === 'object' && typeof v.message === 'string') return v.message;
      }
      return null;
    };
    const said = pick('msg', 'message', 'event');
    const why = pick('err', 'error', 'exception', 'exc_info');
    const both = [said, why && !said?.includes(why) ? why : null].filter(Boolean).join(': ');
    return both ? both.split('\n')[0] : null;
  } catch {
    return null;
  }
}

/** A line as a reader sees it: without colours, its time and the word for its level. */
export function plainLine(raw) {
  const text = raw.replace(COLOURS, '').trim();
  let out = fromJson(text) ?? text;
  for (const re of BEFORE) out = out.replace(re, '');
  return out.trim();
}

const MAX = 160;

/**
 * The last line that says what went wrong, short enough for a card; null when none reads like an
 * error (the last line alone would only mislead).
 */
export function lastErrorLine(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].text;
    if (isTrailer(raw) || isManagerLine(raw.trim()) || isSource(lines, i)) continue;
    if (!isErrorLine(raw)) continue;
    const clean = plainLine(raw);
    if (!clean) continue;
    return clean.length > MAX ? `${clean.slice(0, MAX - 3)}…` : clean;
  }
  return null;
}
