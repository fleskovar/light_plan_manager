# Boards in git worktrees

`lpm worktree` gives a git worktree a board in one of two ways. A **link** makes
every command in the worktree use the board of the main checkout. A **copy**
puts a separate board into the worktree, and `lpm worktree merge` brings its
changes back. This page is the user guide (sections 1 to 6), the decisions
behind the feature (section 7) and the known issues (section 8).

The code is in `src/core/storage/paths.ts` (the key `linked_project` in
`resolveBoardDir`), `src/core/storage/worktree.ts` (the link file, the copy
record and the role of each board file), `src/core/storage/git.ts`
(`gitMainWorktree`), `src/core/operations/worktree.ts` (link, unlink, copy and
merge) and `src/cli/commands/worktree.ts` (the command). The tests are in
`test/worktree.test.ts` and `test/cli-worktree.test.ts`.

---

## 1. Quick start

```bash
cd ~/work/shop
git worktree add ../shop-login login      # a second checkout, on the branch login
cd ../shop-login
lpm task next                             # fails: the worktree has no board,
                                          # and the error names the two commands below

lpm worktree link                         # use the board of ~/work/shop from here
lpm task start SH-12                      # the change is in ~/work/shop/.lpm at once

# or, to work on a separate copy:
lpm worktree copy                         # copies ~/work/shop's board into .lpm here
lpm task start SH-12                      # the change is only in the copy
lpm worktree merge --dry-run              # shows what a merge would write
lpm worktree merge                        # writes the changes into ~/work/shop's board
```

## 2. When a worktree needs a board

A git worktree is a second checkout of the same repository, made by
`git worktree add`. git writes only the tracked files into it.

| How the repository keeps `.lpm/` | What a new worktree holds | What to do |
| --- | --- | --- |
| `.lpm/` is in `.gitignore` (the default of `lpm init`) | No `.lpm` folder | `lpm worktree link` or `lpm worktree copy` |
| The board is central: `.lpm/config.yml` holds the key `store`, and `.lpm/` is in `.gitignore` | No `.lpm` folder | `lpm worktree link`. The link follows the pointer of the main checkout. |
| The repository commits `.lpm/` | The board as the branch holds it | Nothing. git merges the board with the code. `lpm worktree link` and `copy` refuse such a checkout. |
| The worktree is a folder below the main checkout, for example `.claude/worktrees/<name>` | No `.lpm` folder | Nothing. A command walks up the folders and finds the board of the main checkout. `lpm worktree` shows "parent folder". |

When a command finds no board and the current folder is in a git worktree whose
main checkout has a board, the error names `lpm worktree link` and
`lpm worktree copy`.

## 3. The link

`lpm worktree link` writes the file `<worktree>/.lpm/config.yml`:

```yaml
# This checkout uses the light-plan board of another project folder,
# usually the main checkout of the same git repository. `lpm worktree`
# shows it, and `lpm worktree unlink` removes this link.
linked_project: "/home/ada/work/shop"
```

| Item | Value |
| --- | --- |
| File | `<checkout>/.lpm/config.yml`. The folder `.lpm` holds no other file. |
| Key | `linked_project` |
| Value | The absolute path of the project folder whose board the checkout uses. A relative value resolves from the folder `.lpm`. A leading `~` is the home folder. |
| Default | Absent. Without the key, the file is a board config or a store pointer. |
| Written by | `lpm worktree link`. The project is `--to <dir>`, else the main checkout of the git repository (`git worktree list --porcelain`, first entry). When the named project is itself linked, the command writes the project that the link names. |
| Removed by | `lpm worktree unlink`. It deletes the file, and the folder `.lpm` when the folder is then empty. |
| Read by | `resolveBoardDir` in `src/core/storage/paths.ts`, and so every `lpm` command, `lpm mcp`, `lpm ui` and `LPM_BOARD_PATH`. |

`resolveBoardDir` reads the key and returns the board of the linked project.
That board can be local (`<project>/.lpm`) or central (the store pointer of the
project). The returned `BoardPaths` has these fields:

| Field | Value |
| --- | --- |
| `lpmDir` | The board folder of the linked project |
| `root` | The linked project folder, not the worktree |
| `linkedFrom` | The worktree folder |

So `lpm store`, `lpm check`, the backups, the project index and git sync treat
the board exactly as in the main checkout. `lpm store` prints one more line,
`linked <worktree>`. `lpm mcp setup` and `lpm agent` write their MCP config
into the worktree and pass the worktree as `--root`, so that the MCP server in
the worktree follows the link.

The command of an action runs in the project folder, and thus in the main checkout.
Set `run_in: workspace` on the action to run its command in the worktree. See
[actions.md](actions.md#the-folder-of-the-command). The command of a condition
always runs in the worktree. To get the name of the branch for an issue, run
`lpm branch <issue>`. See [work-branch.md](work-branch.md).

A link to a folder without `.lpm/config.yml`, or to a folder whose config is
another link, fails with an error that names both folders. A command does not
fall back to another board.

`lpm worktree link` refuses in these cases:

- The checkout is the project that it links to.
- git tracks `.lpm/config.yml` in the checkout.
- The checkout has a board of its own. `--replace` deletes that board first.
  `--replace` refuses a copy whose files changed since the copy or the last
  merge (see section 4). Run `lpm worktree merge` first.

After the write, the command warns when git does not ignore `.lpm/` in the
checkout. A committed link holds a path of one computer.

## 4. The copy

`lpm worktree copy` copies a board into a checkout and writes a copy record.

| Option | Default |
| --- | --- |
| `--from <dir>` | The main checkout of the git repository |
| `--to <dir>` | The current checkout: the top folder of its git work tree |
| `--replace` | Off. Without it, the copy refuses a target that has a board. |

The copy writes into `<to>/.lpm`. When `<to>/.lpm/config.yml` is a store
pointer, the copy writes into the central board folder that it names. A link in
the target is replaced without `--replace`, because a link holds no documents.
The copy runs under the lock of both boards.

The copy treats each file of the board folder by its role (`fileRole` in
`src/core/storage/worktree.ts`):

| Role | Files | Copy | Merge |
| --- | --- | --- | --- |
| `machine` | `.git/`, `lock`, `lock.stale.*`, `project.json`, `worktree.json`, the temporary files of an atomic write | Not copied | Not compared |
| `checkout` | `local.json`, `credentials.json`, `remotes/<name>/credentials*` | Copied only when the target has no such file | Not compared, not changed |
| `derived` | `INDEX.md`, `state.json` | Copied | `INDEX.md` is rendered again. `state.json` takes the larger value of each counter. |
| `document` | Every other file, including `config.yml`, `.gitignore`, `library/`, `views/` and `remotes/` | Copied. A file of the target that the source does not hold is deleted. | Compared three ways (section 5) |

The board's own git repository is not copied. A copy has no `.git` folder, and
git sync does not run in it.

**The copy record** is the file `worktree.json` in the copied board folder:

| Key | Value |
| --- | --- |
| `source_project` | The absolute path of the project that the board came from. `lpm worktree merge` writes back into it. |
| `copied_at` | The ISO time of the copy |
| `merged_at` | The ISO time of the last merge. Absent before the first merge. |
| `ids` | The id of each document at the time of the copy, and after each merge the ids of both boards |
| `files` | Each `document` file (relative path, forward slashes) and its SHA-256 digest at the time of the copy or of the last merge |

The copy adds `worktree.json` to the `.gitignore` of the copied board. `lpm
check` reports a board that holds the file and does not ignore it, and `lpm
check --fix` adds the entry. `lpm worktree` prints the number of `document`
files that differ from the record.

## 5. The merge

`lpm worktree merge` brings the changes of a copy into another board.

| Option | Default |
| --- | --- |
| `--from <dir>` | The current checkout. It must hold a board of its own, not a link. |
| `--into <dir>` | `source_project` of the copy record, else the main checkout of the git repository |
| `--prefer from\|into` | Off. Without it, a conflict stops the merge. |
| `--dry-run` | Off. With it, the merge prints what it would write and writes nothing. |

The merge holds the lock of both boards and takes five steps:

1. **Renumber.** An id that the target holds, that the copy holds, and that the
   copy record does not list, was created in both boards after the copy. The
   copy's document gets the next free number of its prefix: larger than each
   counter of both `state.json` files and than each id in use. The merge
   renames the folder of the document and replaces the id in the text of each
   file that changed since the record (`.md`, `.json`, `.yml`, `.yaml`,
   `.txt`). The id is replaced only as a whole token: `SH-3` does not match
   in `SH-30` or in `XSH-3`.
2. **Compare.** For each `document` file, the merge compares the copy, the
   target and the digest of the record:

   | Copy | Target | Result |
   | --- | --- | --- |
   | Same content as the target, or both lack the file | — | No change |
   | As in the record | Changed | The target keeps its version |
   | Changed, added or deleted | As in the record | The copy's version goes in |
   | Changed | Changed differently | Conflict `both-changed` |
   | Deleted | Changed | Conflict `deleted-in-from` |
   | Changed | Deleted | Conflict `deleted-in-into` |

   Without a copy record, a file that only the copy holds goes in, a file that
   only the target holds stays, and two different versions are the conflict
   `both-added`. No id is renumbered, and the merge prints a warning.
3. **Stop or settle.** Without `--prefer`, a conflict stops the merge before
   any write. The command lists each conflict and exits 1. `--prefer from`
   writes the copy's version of each conflict, and `--prefer into` keeps the
   target's version.
4. **Write.** The merge writes the renamed files into the copy, and the merged
   files into the target. Both `state.json` files get the larger value of each
   counter. `INDEX.md` is rendered again in each board that changed. When the
   target is shared through git (`git_sync:`), the write commits and pushes
   like every other write ([git-sync.md](git-sync.md)).
5. **Record.** The merge updates `worktree.json`. A file with the same content
   in both boards gets its new digest. Every other file keeps its old digest,
   so that the next merge still sees the difference. The next merge therefore
   brings only the newer changes, and it does not undo a change that the target
   made after this merge.

In the copy, a merge writes only the renamed files, `state.json` and
`worktree.json`. It does not bring the changes of the target into the copy. `lpm worktree copy --replace`
does that after a merge.

```
$ lpm worktree merge
renumber  SH-41 -> SH-43 (both boards created the id)
add       board/SH-43/_issue.md
change    board/SH-12/_issue.md
Merged 2 files into /home/ada/work/shop/.lpm
  Run `lpm check` in the target to validate the result.
```

## 6. Removing a worktree

With a link, run `git worktree remove <dir>`. The board of the main checkout
already holds every change.

With a copy, run `lpm worktree merge` first. `git worktree remove` refuses a
worktree with untracked files that git does not ignore. A `.lpm/` that
`.gitignore` lists does not stop it, so git deletes the copy without a warning.

## 7. Decisions

fleskovar requested the feature on 2026-11-25. These decisions were taken
without a review.

| # | Decision | Reason |
| --- | --- | --- |
| 1 | The link stores the project folder, not the board folder. | The link keeps working when the main checkout moves its board between local and central (`lpm store move`). |
| 2 | Through a link, `root` is the linked project, and `linkedFrom` is the worktree. | Every rule that depends on `root` (`isCentralBoard`, `project.json`, the backups, the project index) then gives the same answer as in the main checkout. With the worktree as `root`, `lpm check --fix` in the worktree rewrites `project.json` of a central board to the worktree. `related_files` are relative paths, and a brief prints them as stored, so an agent in the worktree reads them from the worktree. |
| 3 | A link to a link is refused at read time. `lpm worktree link` writes the project at the end of the chain. | One hop keeps the resolution finite and easy to explain, as the store pointer does. |
| 4 | The merge compares whole files, as git sync does ([git-sync.md](git-sync.md)). | light-plan cannot decide whether two edits of one document belong together. A file-level rule never writes conflict markers into a document. |
| 5 | The copy record holds digests, not the file content. | A three-way decision per file needs only to know whether a side changed the file. |
| 6 | An id that both boards created is renumbered in the copy, not in the target. | The target is the board that other people and remotes see. The copy is the private side. |
| 7 | The merge writes the target and the renamed files of the copy, not every change of the target into the copy. | "Bring the board into the main branch" names one direction. The renames go into the copy so that the next merge does not see the same documents as new again. |
| 8 | A board that the code repository commits is refused by link and copy. | Each branch then carries its own board, and git merges it with the code. |

## 8. Known issues

| Issue | How to reproduce it | Workaround |
| --- | --- | --- |
| The link holds an absolute path. | Move or rename the main checkout, then run a command in the worktree. It fails with "... which holds no board". | Run `lpm worktree link --to <new path>`. |
| A renumbered id is not replaced in a file of the copy that did not change since the record. | Write `SH-41` in the body of an issue before the copy, create `SH-41` in the copy, and let the target create `SH-41` too. The old body keeps the text `SH-41`. | Edit the text by hand after the merge. |
| A document that the copy moved and the target changed is a conflict on the old path. | Move `SH-5` under another parent in the copy, and edit `SH-5` in the target. The merge reports `deleted-in-from`. | Run the merge with `--prefer into`, then move the document again in the target. |
| Without a copy record, a moved document appears twice. | Copy a board by hand, move a document in the copy, and merge. | Run `lpm check` after the merge and delete the duplicate. |
| `lpm export --site <dir>` in a linked worktree resolves `<dir>` from the main checkout. | Run `lpm export --site site` in a linked worktree. | Pass an absolute path. |
| Two merges into one target at the same time are serialized by the lock, but two merges in opposite directions at the same time can wait for each other until the lock timeout. | Not tested. Run `lpm worktree merge --from a --into b` and `--from b --into a` at once. | Run one merge at a time. |
| Not tested: a bare repository. `gitMainWorktree` returns null for it, and `--to`, `--from` or `--into` must name the folder. | — | Name the folder. |
