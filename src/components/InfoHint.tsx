import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

interface InfoHintProps {
  title?: string;
  lines: string[];
  align?: 'right' | 'top';
}

export default function InfoHint({ title, lines }: InfoHintProps) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ left: number; bottom: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const open = hovered || pinned;

  // 点击浮层外部任意位置：立即关闭自身，但不拦截/吞掉本次点击（让左栏切步等点击一次生效）
  useEffect(() => {
    if (!pinned && !hovered) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setPinned(false);
      setHovered(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [pinned, hovered]);

  // 始终通过 Portal 向上展开在 ⓘ 按钮正上方，绝不被卡片 overflow 裁切，也绝不向下压住下方输入框
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const updatePosition = () => {
      if (!btnRef.current) return;
      const rect = btnRef.current.getBoundingClientRect();
      const popW = 320;
      const clampedLeft = Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12));
      const bottom = Math.max(12, window.innerHeight - rect.top + 8);
      setCoords({ left: clampedLeft, bottom });
    };
    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open]);

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setPinned((v) => !v);
        }}
        aria-expanded={open}
        aria-label={title ? `查看「${title}」说明` : '查看使用说明'}
        className={`inline-flex items-center justify-center w-5 h-5 rounded-full transition-colors focus:outline-none ${
          open ? 'text-amber-300 bg-zinc-800/90' : 'text-zinc-500 hover:text-amber-300 hover:bg-zinc-800/70'
        }`}
      >
        <Info className="w-3.5 h-3.5" />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            role="tooltip"
            style={{ left: coords.left, bottom: coords.bottom }}
            className="fixed z-50 w-72 sm:w-80 p-3 rounded-lg border border-zinc-700/90 bg-[#0D0E14] shadow-2xl text-left space-y-1.5 text-[11px] leading-relaxed text-zinc-200 pointer-events-auto"
          >
            {title && (
              <div className="font-semibold text-zinc-100 pb-1 border-b border-zinc-800">{title}</div>
            )}
            {lines.map((line, i) => (
              <div key={i} className="text-zinc-300">
                {line}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}
