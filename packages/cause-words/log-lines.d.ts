// SPDX-License-Identifier: AGPL-3.0-only
/** systemd's own lines about a unit, in its journal beside the program's. */
export declare function isManagerLine(text: string): boolean;
/** Lines that follow an error and say nothing more about it. */
export declare function isTrailer(raw: string): boolean;
/** A line of the program's own source, printed above an error. */
export declare function isSource(lines: readonly { text: string }[], i: number): boolean;
/** Whether a line reads like an error. */
export declare function isErrorLine(raw: string): boolean;
/** A line without colours, its time and the word for its level. */
export declare function plainLine(raw: string): string;
/** The last line that says what went wrong, at most 160 characters; null when none does. */
export declare function lastErrorLine(lines: readonly { text: string }[]): string | null;
/** A line whose own level says that it is no error. */
export declare function isCalm(raw: string): boolean;
