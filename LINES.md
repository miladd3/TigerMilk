# Codebase line count

- **Total lines: 21,014** (git-tracked files, `package-lock.json` excluded)
- Date: 2026-12-16
- Commit: `01cbd5e`

## Breakdown by extension

| Extension | Files | Lines |
|-----------|------:|------:|
| .ts | 99 | 10,836 |
| .vue | 58 | 7,265 |
| .md | 21 | 1,450 |
| .sh | 3 | 971 |
| .css | 4 | 232 |
| .json | 7 | 138 |
| .yml | 1 | 32 |
| (no extension) | 1 | 31 |
| .html | 2 | 24 |
| .gitignore | 2 | 15 |
| .mjs | 1 | 11 |
| .dockerignore | 1 | 9 |
| **Total** | **200** | **21,014** |

## Command

```sh
git ls-files | grep -v package-lock.json | xargs cat | wc -l
```

Lines are counted as newline characters, as `wc -l` does. This file was added after the count, so it is not included.
