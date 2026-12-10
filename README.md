# Cloudfire

**Keep your websites private. One passcode at a time.**

Cloudfire is a browser extension that lets you protect websites, individual pages and local files with a passcode. Lock an entire domain or choose specific URLs without restricting access to the rest of the website.

<p align="left">
  <a href="https://Nikkdot.github.io/Cloudfire/download">
    <img src="https://img.shields.io/badge/Download-Latest%20Release-2f81f7?style=flat-square&logo=github&logoColor=white" alt="Download">
  </a>
  <a href="https://github.com/Nikkdot">
    <img src="https://img.shields.io/badge/Creator-Nikkdot-30363d?style=flat-square&logo=github&logoColor=white" alt="Creator">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-3da66b?style=flat-square" alt="MIT License">
  </a>
</p>

---

## Features

### Flexible Page Protection

- Lock an entire domain or a specific URL.
- Protect individual routes and SPA pages, such as a specific Telegram conversation.
- Lock local files using `file:///` paths.
- Use one Global PIN or assign separate passcodes to individual websites.

### Automatic Protection

- Detect client-side navigation and protect SPA route transitions.
- Automatically relock pages after a configured period.
- Lock automatically when the browser has been idle.
- Apply a cooldown after repeated incorrect passcode attempts.

### Quick Controls

- Press `Alt + Shift + L` to lock all open tabs.
- Switch between Dark and Light themes.

---

## Installation

Cloudfire can be installed through Chrome or Microsoft Edge using Developer Mode.

1. Download the latest release from the [Download Page](https://Nikkdot.github.io/Cloudfire/download).
2. Extract the downloaded ZIP file.
3. Open your browser's extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
4. Enable **Developer mode**.
5. Select **Load unpacked**.
6. Choose the extracted Cloudfire folder.
7. Complete the initial setup by creating your panel password and default PIN.

Cloudfire is now ready to use.

## Protecting Local Files

Cloudfire can also lock files opened directly from your computer.

To enable this feature:

1. Open your browser's extensions page.
2. Find Cloudfire and select **Details**.
3. Enable **Allow access to file URLs**.

You can now protect local pages and files using their `file:///` paths.

---

## Support

Found a bug or have a suggestion?

[Open a GitHub Issue](https://github.com/Nikkdot/Cloudfire/issues).

---

## License

Released under the [MIT License](LICENSE).
