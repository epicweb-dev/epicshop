import { Icon } from '#app/components/icons.tsx'
import { SimpleTooltip } from '#app/components/ui/tooltip.tsx'

export function PreviewPanelToggle({
	previewHidden,
	onToggle,
}: {
	previewHidden: boolean
	onToggle: () => void
}) {
	const label = previewHidden ? 'Show preview panel' : 'Hide preview panel'
	return (
		<SimpleTooltip content={label} side="bottom">
			<button
				type="button"
				aria-label={label}
				onClick={onToggle}
				className="text-foreground hover:bg-muted focus-visible:ring-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none"
			>
				<Icon
					name={previewHidden ? 'PanelRightOpen' : 'PanelRightClose'}
					size="lg"
					className="hidden lg:inline"
				/>
				<Icon
					name={previewHidden ? 'PanelBottomOpen' : 'PanelBottomClose'}
					size="lg"
					className="lg:hidden"
				/>
			</button>
		</SimpleTooltip>
	)
}
