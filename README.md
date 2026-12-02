# X Quick Block

A Chrome Manifest V3 extension that adds a `Block` button at the right end of the header actions in posts and replies on x.com and twitter.com. It sits next to Grok when recognized, or next to the More (⋯) menu otherwise. If there is no More menu, it falls back to the author's name. Supports dynamically loaded posts and in-page navigation.

## Installation

1. Download and extract this repository, or clone it:
   ```sh
   git clone https://github.com/v0y4g3r/x-quick-block.git
   ```
2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `x-quick-block` folder containing `manifest.json`.
5. Refresh any open X tabs and sign in to use the extension.

**No dependency installation, build step, or API key is required.** If you have an extension ZIP, extract it first; Chrome's **Load unpacked** option cannot load ZIP files directly.

## Usage

Click `Block` on a post or reply to queue its author. The extension processes the queue in order, verifies each `@handle` in X's native UI, and spaces native confirmations at least three seconds apart within the tab. **Clicking Block authorizes a real block without an additional confirmation from you.** This spacing does not guarantee that X will accept the request. To undo a block, use X's blocked accounts settings.

The progress ring at the top right shows pending and processed entries. Duplicate clicks for the same queued account are disabled. Failed entries are not retried automatically, and reloading or closing the tab clears the queue. The clicked post or reply is hidden immediately while it is queued and restored if the native flow fails. This is a local display change, not confirmation that X blocked the account. After submission, other visible buttons for the same account display `已提交` (Submitted).

The Block button is in English; status messages and notifications are currently in Chinese.

## Safety and Limitations

- Runs only on X and Twitter HTTPS pages. Does not request storage, cookie, or additional browser permissions.
- No background service, login-token access, private API calls, or data uploads.
- Only queues authors whose Block button you explicitly click; does not discover or add accounts automatically.
- Asks you to close any existing menu or dialog before starting.
- Both the menu and confirmation dialog must contain the target account's `@handle`. If they do not match, the extension stops rather than selecting another action or unblocking anyone.
- Submitted means the native confirmation button was clicked and the dialog disappeared; **it is not server-side verification of success**. Check X's feedback and blocked accounts list. If a network error occurs, refresh the page before retrying.
- Your own posts, ads, or already-blocked accounts may not offer a native block action. In that case, the operation times out and prompts you to handle it manually.
- X redesigns, experimental interfaces, menus without handles, or changes to confirmation dialogs may break automation. The extension does not guess which button to click. A timeout may leave a native menu or dialog open; close or handle it manually.
- Automated tests use a simulated DOM. The extension has not been verified against a real, signed-in X account. For your first attempt, choose an account you genuinely want to block and check the result.

## Development and Testing

```sh
npm ci
npm test
node --check content.js
```

After making changes, reload the extension at `chrome://extensions/`, then refresh your X tab.
