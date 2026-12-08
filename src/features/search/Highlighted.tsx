/**
 * 把搜索命中的片段包进 <mark>。
 *
 * 为什么在组件里再判一次空 needle：调用方（GameCard / GameRow）是无条件渲染的，
 * 空 needle 时返回纯字符串能让 React 少一层 span，列表里几百个卡片省下的
 * 就是几百个 DOM 节点。
 */
import { Fragment } from 'react';

import { splitHighlight } from './highlight';

export interface HighlightedProps {
  text: string;
  needle: string;
}

export function Highlighted({ text, needle }: HighlightedProps) {
  if (!needle.trim()) return <>{text}</>;
  const segments = splitHighlight(text, needle);
  if (segments.length === 1 && !segments[0].matched) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={index}>
          {segment.matched ? (
            <mark className="rounded-sm bg-primary/20 px-0.5 text-inherit">{segment.text}</mark>
          ) : (
            segment.text
          )}
        </Fragment>
      ))}
    </>
  );
}
