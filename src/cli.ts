import { Workspace } from './workspace.ts';
import { readModelConfig, workspaceRoot } from './config.ts';
import { createTagger } from './ai.ts';
import { collectPublicArticle } from './collector.ts';

async function main() {
  if (process.argv[2] !== 'organize') throw new Error('用法：vp run organize');
  const model = readModelConfig();
  const workspace = new Workspace(workspaceRoot(), {
    tagger: model ? createTagger(model) : undefined,
    collector: collectPublicArticle,
  });
  console.log('懒记 · 开始整理（仅处理新增或已修改的内容）');
  const report = await workspace.organize();
  console.log(`已整理 ${report.organized} 条，未变化 ${report.skipped} 条，未完成 ${report.failed} 条。`);
  for (const error of report.errors) console.error(`✗ ${error.title}：${error.message}`);
  if (report.failed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : '整理失败');
  process.exitCode = 1;
});
