import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getPageMap } from 'nextra/page-map';
import { Footer, Layout, Navbar } from 'nextra-theme-docs';
import 'nextra-theme-docs/style.css';
import './docs.css';
import { DocsThemeBoundary } from './docs-theme-boundary';

export const metadata: Metadata = {
  title: {
    default: 'ProCharting Docs',
    template: '%s | ProCharting Docs',
  },
  description:
    'Connect an AI client to the ProCharting MCP server or build safe Python strategies in the Backtester.',
};

export default async function DocsLayout({ children }: { children: ReactNode }) {
  const navbar = (
    <Navbar
      logo={
        <span>
          <strong>ProCharting</strong> <span style={{ opacity: 0.6 }}>Docs</span>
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
            <Footer>
              ProCharting Docs · MCP server and Python SDK · {new Date().getFullYear()}
            </Footer>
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
