// Zimbra Modern UI zimlet: adds the "AI: составить ответ" button to the mail
// composer toolbar (slot::composer-toolbar-end). The client passes the current
// editor as `activeEditor`; it is null on the first render and filled in later,
// so the slot renders nothing until the editor exists.
import { createElement } from 'preact';
import AiReplyButton from './components/ai-reply-button';

export default function Zimlet(context) {
	const { plugins } = context;
	const exports = {};

	const ComposerSlot = props => {
		const editor = props && props.activeEditor;
		if (!editor) {
			return null;
		}
		return <AiReplyButton context={context} getComposer={() => editor} />;
	};

	exports.init = function init() {
		plugins.register('slot::composer-toolbar-end', ComposerSlot);
	};

	return exports;
}
