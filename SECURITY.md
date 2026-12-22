# Security Policy

`dgpt` is a coding agent that runs with the rights of the user who starts it. It has no sandbox: the model can read and
change files and run commands. Use a container or a virtual machine for work that needs a stronger boundary, and use
only repositories, extensions, skills and MCP servers that you trust.

## Reporting a vulnerability

Do not describe a vulnerability in public. Open an [issue](https://github.com/Leehyunbin0131/dgpt-cli/issues) that says
only that you found one, and the maintainer will arrange a private channel. There, send the version (`dgpt --version`),
the steps to reproduce it and its impact.

In scope is what this repository adds: the D:GPT connection and its handling of API keys, the installers, `dgpt update`,
the release workflow and the changes in `src/pi-patches.ts`.

`dgpt` is built on [Pi](https://github.com/earendil-works/pi). Report a vulnerability that also exists in Pi to its
developers, as described in [their policy](https://github.com/earendil-works/pi/blob/main/SECURITY.md).

Out of scope: prompt injection, output of the model, files or settings on the machine that an attacker can already
write, and extensions or MCP servers that the user installed.
