// Local starter templates. Content is synthetic and generic; every template is built locally (no
// network, no shared files) and instantiated with fresh IDs by instantiate.ts.

export type TemplateKind = 'doc' | 'sheet' | 'slides'
export type TemplateInfo = { id: string; kind: TemplateKind; name: string; description: string }

export const templateCatalog: TemplateInfo[] = [
  {
    id: 'brief',
    kind: 'doc',
    name: 'Project brief',
    description: 'Summary, goals, audience, scope, timeline, risks and approvals on one page.',
  },
  {
    id: 'project-plan',
    kind: 'doc',
    name: 'Project plan',
    description:
      'Objectives, workstreams with owners and dates, milestones, dependencies and communication.',
  },
  {
    id: 'report',
    kind: 'doc',
    name: 'Status report',
    description: 'Highlights, a metrics table, risks and issues, and a checklist of next steps.',
  },
  {
    id: 'budget',
    kind: 'sheet',
    name: 'Budget',
    description: 'Planned versus actual by category with differences, totals and a chart.',
  },
  {
    id: 'tracker',
    kind: 'sheet',
    name: 'Task tracker',
    description:
      'Tasks with owners, status and priority dropdowns, due dates, highlighting and a summary.',
  },
  {
    id: 'pitch',
    kind: 'slides',
    name: 'Pitch deck',
    description:
      'Seven slides: title, problem, solution, traction chart, business model, team and close.',
  },
]

export const templateById = (id: string) => templateCatalog.find((t) => t.id === id)
