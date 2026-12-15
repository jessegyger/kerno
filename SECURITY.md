# Security Policy

## Local-First Security Model

Open-source Kerno runs **100% locally in your browser**:
- CAD documents (`.krno`), assets, and caches stay in your browser's Origin Private File System (OPFS).
- Expressions are parsed and evaluated with an in-house parser (no `eval` or `new Function`).
- Optional BYOK AI API keys are stored locally in your browser and sent only to the provider you configure.
- Optional local services (the Vite LAN dev server, Remote Kernel Compute, Live MCP Server, and the Fusion 360 Bridge on `127.0.0.1`) are intended for trusted local machines/networks and require explicit local opt-in.

## Reporting a Vulnerability

If you discover a security vulnerability in Kerno (for example, XSS, expression parser escape, unsafe file import handling, local server exposure, or Fusion Bridge token bypass), **please do not open a public GitHub issue**.

Instead, please report it privately using **GitHub Security Advisories**:
- Go to the **Security** tab of `https://github.com/jessegyger/kerno` and click **"Report a vulnerability"**.

Please include:
- A clear description of the vulnerability and its potential impact,
- Minimal reproduction steps (or a sample file/payload),
- Your environment (OS, browser, local server vs. hosted build).

We will acknowledge receipt and work with you to verify and address the issue before public disclosure.
