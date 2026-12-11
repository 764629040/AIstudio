import type { ReviewFindingView } from '../api.ts';

const SEVERITY_LABEL: Record<ReviewFindingView['severity'], { label: string; badge: string }> = {
  notice: { label: '值得留意', badge: 'bg-yellow-500/15 border-yellow-500/50 text-yellow-300' },
  warning: { label: '可能影响效果', badge: 'bg-orange-500/15 border-orange-500/50 text-orange-300' },
  critical: { label: '明显冲突', badge: 'bg-red-500/15 border-red-500/50 text-red-300' },
};

const CATEGORY_LABEL: Record<ReviewFindingView['category'], string> = {
  story_logic: '剧情逻辑',
  character: '人物一致性',
  emotion: '高潮情绪',
  continuity: '连续性',
  scene: '场景连续性',
  prop: '道具连续性',
  shot_transition: '镜头衔接',
  image_video_consistency: '图/视频一致性',
  generation_feasibility: '生产可执行性',
};

const PROMPT_TYPE_LABEL: Record<ReviewFindingView['relatedPromptType'], string> = {
  image: '静态图片提示词',
  video: '动态视频提示词',
  both: '图片 + 视频提示词',
  none: '整体建议',
};

interface Props {
  finding: ReviewFindingView;
  onResolve?: () => void;
  onIgnore?: () => void;
  compact?: boolean;
}

/** 单个审片问题详情卡：只读展示判断依据 + 用户处置（不改提示词）。 */
export default function ReviewFindingCard({ finding, onResolve, onIgnore, compact }: Props) {
  const sev = SEVERITY_LABEL[finding.severity];
  return (
    <div
      data-testid={`review-finding-${finding.findingId}`}
      className="rounded-xl border border-zinc-800 bg-[#0E1018] p-3 space-y-2"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold border ${sev.badge}`}>
          {sev.label}
        </span>
        <span className="text-[10px] text-zinc-400">{CATEGORY_LABEL[finding.category]}</span>
        <span className="text-[10px] text-zinc-500">置信度：{finding.confidence === 'high' ? '高' : finding.confidence === 'medium' ? '中' : '低'}</span>
        <span className="ml-auto text-[10px] text-zinc-500">{PROMPT_TYPE_LABEL[finding.relatedPromptType]}</span>
      </div>

      <div className="text-xs font-semibold text-zinc-100">{finding.title}</div>
      {finding.description && <div className="text-[11px] text-zinc-300 leading-relaxed">{finding.description}</div>}

      {!compact && (
        <div className="space-y-1.5 text-[11px] leading-relaxed">
          {finding.evidence && (
            <div>
              <span className="text-zinc-400">判断依据：</span>
              <span className="text-zinc-200">{finding.evidence}</span>
            </div>
          )}
          {finding.impact && (
            <div>
              <span className="text-zinc-400">可能影响：</span>
              <span className="text-zinc-200">{finding.impact}</span>
            </div>
          )}
          {finding.suggestion && (
            <div>
              <span className="text-zinc-400">处理建议：</span>
              <span className="text-zinc-200">{finding.suggestion}</span>
            </div>
          )}
        </div>
      )}

      {(onResolve || onIgnore) && (
        <div className="flex items-center gap-2 pt-1">
          {onResolve && (
            <button
              type="button"
              onClick={onResolve}
              className="h-7 px-2.5 rounded-md border border-emerald-500/50 text-emerald-300 text-[11px] hover:bg-emerald-500/10"
            >
              标记已处理
            </button>
          )}
          {onIgnore && (
            <button
              type="button"
              onClick={onIgnore}
              className="h-7 px-2.5 rounded-md border border-zinc-700 text-zinc-400 text-[11px] hover:bg-zinc-800"
            >
              忽略此问题
            </button>
          )}
        </div>
      )}
    </div>
  );
}
