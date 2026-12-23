# Security

Please don't open a public issue for a security problem. [Report it privately on GitHub](https://github.com/miladd3/tigermilk/security/advisories/new) instead, with the steps to make it happen.

Fixes go to the latest version only. TigerMilk is young and made by one person, so there is no promised response time.

## What to know before you run it

- It is made for one person. Whoever can open it can make agents run code.
- Keep it on a private network, or behind Tailscale. Set a password when others can reach it.
- Agents run with the rights of the user TigerMilk runs as, and can read what that user can read. That includes the saved GitHub token, so give the token only the repositories TigerMilk should work on.
- Code and text from outside, like a pull request, can try to mislead an agent. Review what it did before you merge.

The [guide](docs/guide.md#run-it-on-a-server) has the details.
