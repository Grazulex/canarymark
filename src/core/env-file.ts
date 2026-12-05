import {
	chmodSync,
	chownSync,
	existsSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export interface EnvBlock {
	header: string;
	footer: string;
	entries: [string, string][];
}

function lineEnding(content: string): string {
	return content.includes('\r\n') ? '\r\n' : '\n';
}

function splitLines(content: string): string[] {
	return content.split(/\r?\n/);
}

export function definedNames(content: string): Set<string> {
	const names = new Set<string>();
	for (const line of splitLines(content)) {
		const match = ASSIGNMENT.exec(line);
		if (match?.[1]) {
			names.add(match[1]);
		}
	}
	return names;
}

export function pickName(candidates: string[], taken: Set<string>): string | null {
	return candidates.find((name) => !taken.has(name)) ?? null;
}

/**
 * The block always starts on its own line. It ends with a line ending, except when the original
 * file had no trailing newline: then the block stays unterminated, which is what lets removeBlock
 * tell the two cases apart and restore the original bytes.
 */
export function appendBlock(content: string, block: EnvBlock): string {
	const eol = lineEnding(content);
	const lines = [
		block.header,
		...block.entries.map(([name, value]) => `${name}=${value}`),
		block.footer,
	];
	const body = lines.join(eol);
	if (content === '') {
		return body + eol;
	}
	if (content.endsWith('\n')) {
		return content + body + eol;
	}
	return content + eol + body;
}

export interface BlockLine {
	text: string;
	start: number;
	end: number;
	terminated: boolean;
}

export interface BlockRange {
	lines: BlockLine[];
	/** Index of the header line and of the footer line in `lines`. */
	first: number;
	last: number;
}

/**
 * Locates the block: the header must appear exactly once and be followed by the footer.
 * Returns null otherwise. Shared by status, uninstall and snippets.
 */
export function findBlock(content: string, header: string, footer: string): BlockRange | null {
	const lines: BlockLine[] = [];
	let pos = 0;
	while (pos <= content.length) {
		const nl = content.indexOf('\n', pos);
		if (nl === -1) {
			lines.push({ text: content.slice(pos), start: pos, end: content.length, terminated: false });
			break;
		}
		const raw = content.slice(pos, nl);
		lines.push({
			text: raw.endsWith('\r') ? raw.slice(0, -1) : raw,
			start: pos,
			end: nl + 1,
			terminated: true,
		});
		pos = nl + 1;
	}

	const headerAt = lines.flatMap((line, i) => (line.text === header ? [i] : []));
	if (headerAt.length !== 1) {
		return null;
	}
	const first = headerAt[0] as number;
	const last = lines.findIndex((line, i) => i > first && line.text === footer);
	return last === -1 ? null : { lines, first, last };
}

export function removeBlock(content: string, header: string, footer: string): string | null {
	const block = findBlock(content, header, footer);
	if (block === null) {
		return null;
	}
	const { lines, first, last } = block;
	let start = (lines[first] as BlockLine).start;
	const end = (lines[last] as BlockLine).end;
	if (!(lines[last] as BlockLine).terminated && start > 0) {
		start -= content[start - 2] === '\r' ? 2 : 1;
	}
	return content.slice(0, start) + content.slice(end);
}

/**
 * Sets `name=value` inside the block delimited by header and footer: replaces the line when the
 * name is already there, otherwise inserts it just before the footer. Returns null when the block
 * cannot be located (header not found exactly once, or no footer after it).
 */
export function setInBlock(
	content: string,
	header: string,
	footer: string,
	name: string,
	value: string
): string | null {
	const block = findBlock(content, header, footer);
	if (block === null) {
		return null;
	}
	const eol = lineEnding(content);
	const { lines, first, last } = block;
	for (let i = first + 1; i < last; i++) {
		const line = lines[i] as BlockLine;
		const match = ASSIGNMENT.exec(line.text);
		if (match?.[1] === name) {
			const ending = content.slice(line.start + line.text.length, line.end);
			return `${content.slice(0, line.start)}${name}=${value}${ending}${content.slice(line.end)}`;
		}
	}
	const at = (lines[last] as BlockLine).start;
	return `${content.slice(0, at)}${name}=${value}${eol}${content.slice(at)}`;
}

export function appendEmptyKeys(content: string, names: string[]): string {
	const eol = lineEnding(content);
	const prefix = content === '' || content.endsWith('\n') ? content : content + eol;
	return prefix + names.map((name) => `${name}=${eol}`).join('');
}

export function removeKeys(content: string, names: string[]): string {
	const drop = new Set(names);
	const eol = lineEnding(content);
	const kept = content.split(/(?<=\n)/).filter((chunk) => {
		const match = ASSIGNMENT.exec(chunk.replace(/\r?\n$/, ''));
		return !(match?.[1] && drop.has(match[1]) && match[2]?.trim() === '');
	});
	const result = kept.join('');
	return result === '' || result.endsWith('\n') ? result : result + eol;
}

function parseValue(raw: string): string {
	const value = raw.trim();
	const quote = value[0];
	if (quote === '"' || quote === "'") {
		const close = value.indexOf(quote, 1);
		return close === -1 ? value.slice(1) : value.slice(1, close);
	}
	const comment = value.search(/\s#/);
	return (comment === -1 ? value : value.slice(0, comment)).trim();
}

export function readLureValues(content: string, names: string[]): Map<string, string> {
	const wanted = new Set(names);
	const values = new Map<string, string>();
	for (const line of splitLines(content)) {
		const match = ASSIGNMENT.exec(line);
		const name = match?.[1];
		if (name && wanted.has(name)) {
			values.set(name, parseValue(match?.[2] ?? ''));
		}
	}
	return values;
}

export function writeAtomic(path: string, content: string): void {
	const target = existsSync(path) ? realpathSync(path) : path;
	const info = existsSync(target) ? statSync(target) : null;
	const temp = join(dirname(target), `.${basename(target)}.${process.pid}.${Date.now()}.tmp`);
	try {
		writeFileSync(temp, content, { mode: 0o600 });
		chmodSync(temp, info ? info.mode & 0o7777 : 0o600);
		if (info) {
			try {
				chownSync(temp, info.uid, info.gid);
			} catch {
				// not allowed to change the owner: keep the current one
			}
		}
		renameSync(temp, target);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}
