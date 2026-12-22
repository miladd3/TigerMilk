The Update button runs `install.sh` of the new commit through `systemd-run --user`, not as a child of Factory.

`install.sh` restarts Factory, and systemd then kills everything Factory started, so a child would be killed halfway. A unit of its own survives. It writes to `data/update.log` (first line: the commit), which the restarted Factory reads to say why an update failed.

The running commit comes from the archive GitHub serves (`git get-tar-commit-id`) and is saved in `app/version.env`, next to the code, so it is right again when a failed update puts the old folder back. A checkout and `--build` have no version and never look for updates.

An install from before this feature has no version either: run the install command once by hand, then the button works.
