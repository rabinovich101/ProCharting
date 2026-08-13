import { generateStaticParamsFor, importPage } from 'nextra/pages';
import { useMDXComponents as getMDXComponents } from '../../../mdx-components';

type DocsPageProps = {
  params: Promise<{ mdxPath?: string[] }>;
};

export const generateStaticParams = generateStaticParamsFor('mdxPath');

export async function generateMetadata({ params }: DocsPageProps) {
  const { metadata } = await importPage((await params).mdxPath);
  return metadata;
}

const Wrapper = getMDXComponents({}).wrapper!;

export default async function DocsPage(props: DocsPageProps) {
  const params = await props.params;
  const { default: MDXContent, toc, metadata, sourceCode } = await importPage(params.mdxPath);

  return (
    <Wrapper toc={toc} metadata={metadata} sourceCode={sourceCode}>
      <MDXContent {...props} params={params} />
    </Wrapper>
  );
}
