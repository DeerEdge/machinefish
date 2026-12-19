/** A curated Claude Code plugin; `plugin` is what `claude plugin install` takes. `needs` is setup the user does. */
export type CatalogItem = { id: string; name: string; description: string; plugin: string; needs?: string }

const official = (id: string, name: string, description: string, needs?: string): CatalogItem => ({
  id,
  name,
  description,
  plugin: `${id}@claude-plugins-official`,
  needs,
})

/** Most installed first. */
export const catalog: CatalogItem[] = [
  official('frontend-design', 'Frontend Design', 'Distinctive, production-grade UI instead of generic layouts.'),
  official('superpowers', 'Superpowers', 'Skills for brainstorming, planning, TDD and systematic debugging.'),
  official('code-review', 'Code Review', 'Reviews a pull request with several agents and confidence scoring.'),
  official(
    'context7',
    'Context7',
    'Current, version-specific library docs pulled into context (MCP).',
    'Context7 sign-in or API key',
  ),
  official('skill-creator', 'Skill Creator', 'Creates, tests and improves your own skills.'),
  official('code-simplifier', 'Code Simplifier', 'Simplifies recently changed code without changing behavior.'),
  official('playwright', 'Playwright', 'Drives a real browser to test and inspect web pages (MCP).'),
  {
    id: 'parallel',
    name: 'Parallel',
    description: 'Web search, research and page extraction; no account needed for search (MCP).',
    plugin: 'parallel@anthropic-plugin-directory',
    needs: 'Parallel sign-in for deep research',
  },
  official('github', 'GitHub', 'Issues, pull requests and repositories from Claude (MCP).', 'GitHub token'),
  official('security-guidance', 'Security Guidance', 'Warns about risky patterns while Claude edits files.'),
  official('feature-dev', 'Feature Dev', 'Guided feature work: explore, design an architecture, build, review.'),
  official(
    'typescript-lsp',
    'TypeScript LSP',
    'TypeScript language server for definitions and diagnostics.',
    'typescript-language-server on PATH',
  ),
  official('commit-commands', 'Commit Commands', 'Slash commands to commit, push and open a PR.'),
  official('chrome-devtools-mcp', 'Chrome DevTools', 'Debugs and profiles pages in Chrome via DevTools (MCP).'),
  official('pr-review-toolkit', 'PR Review Toolkit', 'Specialized reviewers for tests, errors, types and comments.'),
  official('linear', 'Linear', 'Linear issues and projects from Claude (MCP).', 'Linear sign-in (OAuth)'),
]
