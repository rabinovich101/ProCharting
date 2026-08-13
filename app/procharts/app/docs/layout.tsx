import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getPageMap } from 'nextra/page-map';
import { Footer, Layout, Navbar } from 'nextra-theme-docs';
import 'nextra-theme-docs/style.css';
import './docs.css';
import { DocsThemeBoundary } from './docs-theme-boundary';

export const metadata: Metadata = {
  title: {
    default: 'Python SDK | ProCharting Docs',
    template: '%s | ProCharting Docs',
  },
  description:
    'Write, validate, and run Python strategies in the ProCharting Backtester with the AST-only strategy SDK.',
};

export default async function DocsLayout({ children }: { children: ReactNode }) {
  const navbar = (
    <Navbar
      logo={
        <span>
          <strong>ProCharting</strong> <span style={{ opacity: 0.6 }}>Python SDK</span>
        </span>
      }
      logoLink="/docs"
      projectLink="https://github.com/rabinovich101/ProCharting"
    />
  );

  return (
    <DocsThemeBoundary>
      <div className="procharting-docs-shell">
        <Layout
          docsRepositoryBase="https://github.com/rabinovich101/ProCharting/tree/main/app/procharts"
          editLink="Edit this page on GitHub"
          feedback={{
            content: 'Questions? Open an issue',
          }}
          footer={
            <Footer>ProCharting Python SDK · AST-only beta · {new Date().getFullYear()}</Footer>
          }
          navbar={navbar}
          nextThemes={{ storageKey: 'procharting-docs-theme' }}
          pageMap={await getPageMap('/docs')}
          sidebar={{ defaultMenuCollapseLevel: 1 }}
          toc={{ title: 'On this page' }}
        >
          {children}
        </Layout>
      </div>
    </DocsThemeBoundary>
  );
}
