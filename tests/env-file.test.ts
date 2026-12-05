import {
	chmodSync,
	lstatSync,
	mkdtempSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
	appendBlock,
	appendEmptyKeys,
	definedNames,
	pickName,
	readLureValues,
	removeBlock,
	removeKeys,
	writeAtomic,
} from '../src/core/env-file.js';

const BLOCK = {
	header: '# header from api',
	footer: '# footer from api',
	entries: [
		['LURE_URL', 'https://example.test/a'],
		['LURE_KEY', 'abc123'],
	] as [string, string][],
};

test.each([
	['LF', 'A=1\nB=2\n'],
	['CRLF', 'A=1\r\nB=2\r\n'],
	['no trailing newline', 'A=1'],
	['no trailing newline CRLF', 'A=1\r\nB=2'],
	['empty', ''],
	['quotes and export', 'export A="x y"\nB=\'z\' # note\n'],
])('restores %s byte for byte', (_, original) => {
	const added = appendBlock(original, BLOCK);
	expect(added).toContain('LURE_KEY=abc123');
	expect(removeBlock(added, BLOCK.header, BLOCK.footer)).toBe(original);
});

test('uses the file line ending', () => {
	const added = appendBlock('A=1\r\n', BLOCK);
	expect(added).toBe(
		'A=1\r\n# header from api\r\nLURE_URL=https://example.test/a\r\nLURE_KEY=abc123\r\n# footer from api\r\n'
	);
	expect(added.replace(/\r\n/g, '')).not.toContain('\n');
});

test('sees exported and quoted names', () => {
	expect(definedNames('export A=1\nB="x"\n# C=3\n')).toEqual(new Set(['A', 'B']));
});

test('pickName takes the first free candidate', () => {
	expect(pickName(['A', 'B', 'C'], new Set(['A', 'B']))).toBe('C');
	expect(pickName(['A'], new Set(['A']))).toBeNull();
});

test('returns null when the header is missing', () => {
	expect(removeBlock('A=1\n', BLOCK.header, BLOCK.footer)).toBeNull();
});

test('returns null when the footer is missing', () => {
	expect(removeBlock('A=1\n# header from api\nX=1\n', BLOCK.header, BLOCK.footer)).toBeNull();
});

test('returns null when the block appears twice', () => {
	const once = appendBlock('A=1\n', BLOCK);
	expect(removeBlock(appendBlock(once, BLOCK), BLOCK.header, BLOCK.footer)).toBeNull();
});

test('reads only requested values', () => {
	expect([...readLureValues('REAL=secret\nLURE=x\n', ['LURE']).keys()]).toEqual(['LURE']);
});

test('readLureValues unquotes values', () => {
	const m = readLureValues('export A="x y"\nB=\'z\' # note\nC=plain # c\n', ['A', 'B', 'C']);
	expect(Object.fromEntries(m)).toEqual({ A: 'x y', B: 'z', C: 'plain' });
});

test('example keys are appended and removed', () => {
	const added = appendEmptyKeys('A=\nB=1', ['X', 'Y']);
	expect(added).toBe('A=\nB=1\nX=\nY=\n');
	expect(removeKeys(added, ['X', 'Y'])).toBe('A=\nB=1\n');
	expect(removeKeys('A=1\nX=secret\n', ['X'])).toBe('A=1\nX=secret\n');
});

function tmp(): string {
	return mkdtempSync(join(tmpdir(), 'cm-env-'));
}

test('keeps a symlink and updates its target', () => {
	const dir = tmp();
	const target = join(dir, 'real.env');
	const link = join(dir, '.env');
	writeFileSync(target, 'A=1\n');
	symlinkSync(target, link);
	writeAtomic(link, 'A=2\n');
	expect(lstatSync(link).isSymbolicLink()).toBe(true);
	expect(readFileSync(target, 'utf8')).toBe('A=2\n');
});

test('preserves file mode', () => {
	const dir = tmp();
	const file = join(dir, '.env');
	writeFileSync(file, 'A=1\n');
	chmodSync(file, 0o640);
	writeAtomic(file, 'A=2\n');
	expect(statSync(file).mode & 0o777).toBe(0o640);
});

test('creates a missing file as 0600', () => {
	const file = join(tmp(), '.env');
	writeAtomic(file, 'A=1\n');
	expect(statSync(file).mode & 0o777).toBe(0o600);
});
