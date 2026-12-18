import manifestRaw from '../../extension/manifest.json?raw';
import backgroundRaw from '../../extension/background.js?raw';
import contentRaw from '../../extension/content.js?raw';
import cryptoRaw from '../../extension/lib/crypto.js?raw';
import vaultRulesRaw from '../../extension/lib/vault-rules.js?raw';
import popupHtmlRaw from '../../extension/popup.html?raw';
import popupCssRaw from '../../extension/popup.css?raw';
import popupJsRaw from '../../extension/popup.js?raw';
import optionsHtmlRaw from '../../extension/options.html?raw';
import optionsJsRaw from '../../extension/options.js?raw';
import readmeRaw from '../../extension/README.md?raw';

export interface ExtensionFileEntry {
  path: string;
  role: string;
  content: string;
}

export const EXTENSION_FILES: ExtensionFileEntry[] = [
  { path: 'manifest.json', role: 'Manifest V3 configuration & CSP', content: manifestRaw },
  { path: 'background.js', role: 'Service worker crypto, storage & messaging', content: backgroundRaw },
  { path: 'content.js', role: 'Form detection, #autovault-consent & requestSubmit resume', content: contentRaw },
  { path: 'lib/crypto.js', role: 'PBKDF2 (310,000 iter) & AES-256-GCM encryption', content: cryptoRaw },
  { path: 'lib/vault-rules.js', role: 'Origin normalization & duplicate prevention rules', content: vaultRulesRaw },
  { path: 'popup.html', role: 'Extension popup UI structure', content: popupHtmlRaw },
  { path: 'popup.css', role: 'Extension popup dark navy styling', content: popupCssRaw },
  { path: 'popup.js', role: 'Popup dashboard, search, reveal & revoke handlers', content: popupJsRaw },
  { path: 'options.html', role: 'Extension settings & reset page', content: optionsHtmlRaw },
  { path: 'options.js', role: 'Options page controller', content: optionsJsRaw },
  { path: 'README.md', role: 'Installation, security & testing guide', content: readmeRaw },
];
