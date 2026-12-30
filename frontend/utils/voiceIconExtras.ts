import type { IIconData } from 'vuesp-components/components';

// Локальный fallback: иконки microphone пока нет в опубликованном vuesp-components@7.1.0.
// После публикации иконки в vuesp-components этот файл можно удалить.
export const VOICE_ICON_EXTRAS: Record<string, IIconData> = {
  microphone: {
    viewBox: '0 0 24 24',
    mode: 'stroke',
    strokeWidth: 1.4,
    strokeLinecap: 'square',
    strokeLinejoin: 'miter',
    strokeMiterlimit: 2,
    body: '<g fill="none" stroke="currentColor" stroke-linecap="square" stroke-linejoin="miter" stroke-width="1.4"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></g>',
  },
};
