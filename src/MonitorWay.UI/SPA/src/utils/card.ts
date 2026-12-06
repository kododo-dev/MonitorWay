/** A card that fills the page under its header and scrolls inside. */
export const cardSx = {
  flex: '0 1 auto', minHeight: 0, mx: { xs: 2, md: 3.5 }, mb: { xs: 2, md: 3 }, overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: '10px', bgcolor: 'background.paper',
} as const;

/** The names of the columns, in view while the rows scroll. */
export const headSx = {
  position: 'sticky', top: 0, zIndex: 1, py: 1, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider', fontSize: '0.8125rem', fontWeight: 500, color: 'text.secondary',
} as const;
