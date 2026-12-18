// Toolbar button. Reads the current composer body (a plain <textarea> in this
// Modern UI build), asks the backend for a draft and inserts the generated text
// at the caret. The user reviews and sends manually; nothing is sent automatically.
//
// The backend URL is auto-detected from the browser address bar (see constants).
// Response language, model and sampling parameters are controlled on the
// backend (AI_CONFIG_FILE), so changing them does not require rebuilding the zimlet.
import { createElement } from 'preact';
import { useCallback, useState } from 'preact/hooks';
import { AI_TOKEN, REQUEST_TIMEOUT_MS, getBackendUrl } from '../../constants';

const buttonStyle = {
	padding: '5px 12px',
	fontSize: '13px',
	lineHeight: '18px',
	borderRadius: '4px',
	border: '1px solid #9aa7b2',
	background: '#f5f7f9',
	color: '#1f2937',
	cursor: 'pointer'
};

const STRINGS = {
	ru: {
		title: 'Сгенерировать ответ локальной моделью (Ollama). Письмо не отправляется автоматически.',
		idle: 'AI: составить ответ',
		busy: 'AI: генерирую…',
		editorNotReady: 'AI: редактор ещё не готов, попробуйте через секунду.',
		tooShort: 'AI: в письме слишком мало текста.',
		emptyReply: 'пустой ответ от модели',
		timeout: 'превышено время ожидания',
		error: 'AI: ошибка — ',
		inserted: seconds => `AI: черновик вставлен за ${seconds} с. Проверьте текст перед отправкой.`
	},
	en: {
		title: 'Generate a reply with the local Ollama model. The email is never sent automatically.',
		idle: 'AI: draft reply',
		busy: 'AI: generating…',
		editorNotReady: 'AI: the editor is not ready yet, try again in a second.',
		tooShort: 'AI: the message is too short.',
		emptyReply: 'empty model response',
		timeout: 'request timed out',
		error: 'AI: error — ',
		inserted: seconds => `AI: draft inserted in ${seconds}s. Review it before sending.`
	}
};

function uiLanguage() {
	const raw =
		(typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) ||
		(typeof navigator !== 'undefined' && navigator.language) ||
		'ru';
	return String(raw).toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

// The composer editor is an HTMLTextAreaElement. `execCommand('insertText')`
// keeps the client's own state/undo history in sync; if the browser refuses,
// fall back to writing the value through the native setter and emitting input.
function insertIntoTextarea(editor, text) {
	editor.focus();
	const start =
		typeof editor.selectionStart === 'number' ? editor.selectionStart : editor.value.length;
	const end = typeof editor.selectionEnd === 'number' ? editor.selectionEnd : start;

	try {
		if (document.execCommand('insertText', false, text)) {
			return;
		}
	} catch (err) {
		// fall through to manual insertion
	}

	const next = editor.value.slice(0, start) + text + editor.value.slice(end);
	const descriptor = Object.getOwnPropertyDescriptor(
		Object.getPrototypeOf(editor),
		'value'
	);
	if (descriptor && descriptor.set) {
		descriptor.set.call(editor, next);
	} else {
		editor.value = next;
	}
	editor.setSelectionRange(start + text.length, start + text.length);
	editor.dispatchEvent(new Event('input', { bubbles: true }));
}

export default function AiReplyButton({ context, getComposer }) {
	const [busy, setBusy] = useState(false);
	const t = STRINGS[uiLanguage()];

	const notify = useCallback(
		message => {
			try {
				const { dispatch } = context.store;
				dispatch(context.zimletRedux.actions.notifications.notify({ message }));
			} catch (err) {
				// Notifications API differs between Modern UI builds; do not break the button.
				console.log('[zimbra-ai-reply]', message, err);
			}
		},
		[context]
	);

	const handleClick = useCallback(async () => {
		if (busy) {
			return;
		}
		const editor = typeof getComposer === 'function' ? getComposer() : null;
		if (!editor || typeof editor.value !== 'string') {
			notify(t.editorNotReady);
			return;
		}

		const bodyText = String(editor.value || '');
		if (bodyText.replace(/\s+/g, ' ').trim().length < 20) {
			notify(t.tooShort);
			return;
		}

		setBusy(true);
		const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
		const timer = controller
			? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
			: null;

		try {
			// language/tone are intentionally not sent: the backend config decides
			// them. If you enable allow_client_overrides on the backend, you can add
			// e.g. language: 'en' here.
			const backendUrl = getBackendUrl();
			console.log('[zimbra-ai-reply] backend:', backendUrl);
			const response = await fetch(`${backendUrl}/api/draft`, {
				method: 'POST',
				mode: 'cors',
				credentials: 'omit',
				headers: {
					'Content-Type': 'application/json',
					...(AI_TOKEN ? { 'X-AI-Token': AI_TOKEN } : {})
				},
				body: JSON.stringify({
					subject: '',
					body_html: bodyText
				}),
				signal: controller ? controller.signal : undefined
			});

			if (!response.ok) {
				const raw = await response.text();
				let detail = raw;
				try {
					const parsed = JSON.parse(raw);
					if (parsed && parsed.error) {
						detail = parsed.error;
					}
				} catch (err) {
					// keep raw text
				}
				throw new Error(`HTTP ${response.status}: ${String(detail).slice(0, 300)}`);
			}

			const data = await response.json();
			const reply = String((data && data.reply) || '').trim();
			if (!reply) {
				throw new Error(t.emptyReply);
			}

			const prefix = bodyText.length > 0 && !/\n$/.test(bodyText) ? '\n\n' : '';
			insertIntoTextarea(editor, `${prefix}${reply}\n\n`);

			const seconds = typeof data.elapsed_ms === 'number' ? (data.elapsed_ms / 1000).toFixed(1) : '?';
			notify(t.inserted(seconds));
		} catch (err) {
			const message =
				err && err.name === 'AbortError'
					? t.timeout
					: (err && err.message) || String(err);
			// Useful in DevTools when the browser blocks the request (CORS/TLS).
			console.log('[zimbra-ai-reply] backend:', getBackendUrl(), err);
			notify(`${t.error}${message}`);
		} finally {
			if (timer) {
				clearTimeout(timer);
			}
			setBusy(false);
		}
	}, [busy, getComposer, notify, t]);

	return (
		<button
			type="button"
			style={{ ...buttonStyle, opacity: busy ? 0.6 : 1 }}
			disabled={busy}
			onClick={handleClick}
			title={t.title}
		>
			{busy ? t.busy : t.idle}
		</button>
	);
}
