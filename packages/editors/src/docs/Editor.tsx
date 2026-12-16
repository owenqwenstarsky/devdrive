import {
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline,
  List,
  Code2,
  Table2,
  Heading1,
  Heading2,
  Download,
  Upload,
  Quote,
  X,
  ListTree,
  MessageSquare,
} from 'lucide-react'
import { useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import { action, type Detail } from '../../../contracts/src/client'
import { Avatar } from '../../../ui/src/Parts'
import { download, type Tool } from '../session/legacy'
export function Doc({
  data,
  change,
  props,
  d,
  reload,
}: Tool & { d: Detail; reload: () => Promise<void> }) {
  const [anchor, set] = useState('Document')
  const editor = useEditor({
    extensions: [StarterKit, TableKit, Markdown],
    immediatelyRender: false,
    content: data.doc,
    editable: props.x.level > 1,
    onUpdate: ({ editor }) => change({ doc: editor.getJSON() }),
  })
  if (!editor) return null
  const tool = () => editor.chain().focus()
  return (
    <>
      <div className="row scroll tools formatting" role="toolbar" aria-label="Formatting">
        <button aria-label="Undo" title="Undo" onClick={() => tool().undo().run()}>
          <Undo2 />
        </button>
        <button aria-label="Redo" title="Redo" onClick={() => tool().redo().run()}>
          <Redo2 />
        </button>
        <span className="sep" />
        <button
          aria-label="Heading 1"
          title="Heading 1"
          onClick={() => tool().toggleHeading({ level: 1 }).run()}
        >
          <Heading1 />
        </button>
        <button
          aria-label="Heading 2"
          title="Heading 2"
          onClick={() => tool().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 />
        </button>
        <span className="sep" />
        <button aria-label="Bold" title="Bold" onClick={() => tool().toggleBold().run()}>
          <Bold />
        </button>
        <button aria-label="Italic" title="Italic" onClick={() => tool().toggleItalic().run()}>
          <Italic />
        </button>
        <button aria-label="Underline" title="Underline" onClick={() => tool().toggleUnderline().run()}>
          <Underline />
        </button>
        <span className="sep" />
        <button
          aria-label="Bullet list"
          title="Bullet list"
          onClick={() => tool().toggleBulletList().run()}
        >
          <List />
        </button>
        <button
          aria-label="Code block"
          title="Code block"
          onClick={() => tool().toggleCodeBlock().run()}
        >
          <Code2 />
        </button>
        <button
          aria-label="Insert table"
          title="Insert table"
          onClick={() => tool().insertTable({ rows: 3, cols: 3 }).run()}
        >
          <Table2 />
        </button>
        <span className="sep" />
        <button
          className="text-button"
          title="Download as Markdown"
          onClick={() => download(editor.getMarkdown(), props.x.name + '.md')}
        >
          <Download /> Export
        </button>
        <label className="flat text-button" title="Insert a Markdown file">
          <Upload /> Import
          <input
            type="file"
            accept=".md"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) editor.commands.insertContent(await f.text(), { contentType: 'markdown' })
            }}
          />
        </label>
        <button
          className="text-button"
          title="Comment on the selected text"
          onClick={() => {
            const { from, to } = editor.state.selection
            set(editor.state.doc.textBetween(from, to).slice(0, 240) || 'Document')
          }}
        >
          <Quote /> Quote selection
        </button>
      </div>
      <div className="split editor-body">
        <aside className="outline">
          <h3 className="row">
            <ListTree size={16} /> Outline
          </h3>
          {editor.getJSON().content?.map((n, i) =>
            n.type === 'heading' ? (
              <button
                key={i}
                className={'level-' + (n.attrs?.level || 1)}
                onClick={() => editor.view.dom.children[i]?.scrollIntoView()}
              >
                {n.content?.map((v) => ('text' in v ? v.text : '')).join('') || 'Untitled heading'}
              </button>
            ) : null,
          )}
          {!editor.getJSON().content?.some((n) => n.type === 'heading') && (
            <p className="hint">Add headings to build an outline.</p>
          )}
        </aside>
        <EditorContent className="document" editor={editor} />
        <aside className="discussion">
          <h3 className="row">
            <MessageSquare size={16} /> Comments
          </h3>
          <div className="comments">
            {d.comments.map((c, i) => (
              <div className="comment" key={i}>
                <Avatar name={c.author} />
                <div>
                  <strong>{c.author}</strong>
                  {c.anchor !== 'Document' && <blockquote title={c.anchor}>{c.anchor}</blockquote>}
                  <p>{c.text}</p>
                </div>
              </div>
            ))}
            {!d.comments.length && <p className="hint">No comments yet.</p>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const f = e.currentTarget
              void props.run(async () => {
                await action('comment', { anchor, id: props.x.id, value: new FormData(f).get('text') })
                f.reset()
                await reload()
              })
            }}
          >
            <div className="anchor">
              <Quote />
              <span title={anchor}>
                {anchor === 'Document' ? 'Commenting on the whole document' : anchor}
              </span>
              {anchor !== 'Document' && (
                <button
                  type="button"
                  className="flat small end"
                  aria-label="Clear quote"
                  onClick={() => set('Document')}
                >
                  <X />
                </button>
              )}
            </div>
            <textarea name="text" placeholder="Add a comment" aria-label="Comment" required />
            <button className="primary small">Post comment</button>
          </form>
        </aside>
      </div>
    </>
  )
}
