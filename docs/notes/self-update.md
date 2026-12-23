The Update button runs `install.sh` of the new commit through `systemd-run --user`, not as a child of TigerMilk.

`install.sh` restarts TigerMilk, and systemd then kills everything TigerMilk started, so a child would be killed halfway. A unit of its own survives. It writes to `data/update.log` (first line: the commit), which the restarted TigerMilk reads to say why an update failed.

The running commit comes from the archive GitHub serves (`git get-tar-commit-id`) and is saved in `app/version.env`, next to the code, so it is right again when a failed update puts the old folder back. A checkout and `--build` have no version and never look for updates.

An install from before this feature has no version either: run the install command once by hand, then the button works.

Open pages ask for a new version every minute and when the app comes back from the background, because an app installed on a phone has no refresh button and its timers stop in the background. When another version answers than the one the page was loaded from, the page reloads itself, unless there is typed text that is not sent yet.
