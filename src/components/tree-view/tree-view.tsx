import {useMemo} from 'react';
import {Box, Text, useIsScreenReaderEnabled} from 'ink';
import {type TreeViewProps} from '../../types.js';
import {useTreeViewState} from './use-tree-view-state.js';
import {useTreeView} from './use-tree-view.js';
import {TreeViewNode, buildNodeAriaLabel, buildNodeAriaState} from './tree-view-node.js';
import theme from './theme.js';

export function TreeView<T = Record<string, unknown>>({
	data,
	selectionMode = 'none',
	defaultExpanded,
	defaultSelected,
	expanded,
	selected,
	focusedId,
	visibleNodeCount,
	renderNode,
	loadChildren,
	onLoadError,
	onFocusChange,
	onExpandChange,
	onSelectChange,
	isDisabled = false,
	ariaLabel = 'Tree view',
	theme: customTheme,
}: TreeViewProps<T>) {
	const state = useTreeViewState<T>({
		data,
		selectionMode,
		defaultExpanded,
		defaultSelected,
		expanded,
		selected,
		focusedId,
		visibleNodeCount,
		onFocusChange,
		onExpandChange,
		onSelectChange,
	});

	useTreeView<T>({
		isDisabled,
		selectionMode,
		state,
		loadChildren,
		onLoadError,
	});

	// Merge custom style overrides over the default theme. Memoized so row
	// memoization (which compares `styles` by identity) keeps working.
	const styles = useMemo(
		() => ({...theme.styles, ...customTheme?.styles}),
		[customTheme],
	);
	const isScreenReaderEnabled = useIsScreenReaderEnabled();

	return (
		// Ink's aria-role enum does not include "tree"/"treeitem"/"group",
		// so we use "list"/"listitem" as the closest available semantic match.
		<Box
			{...styles.container()}
			aria-role="list"
		>
			{isScreenReaderEnabled ? <Text aria-label={ariaLabel} /> : null}
			{state.hasScrollUp
				? <Text {...styles.scrollIndicator()} aria-label={`${state.viewportFromIndex} more items above`}>
					{'  \u{2191} '}{state.viewportFromIndex} more above
				</Text>
				: null}
			{state.viewportNodes.map(({node, state: nodeState}) => {
				const flatNode = state.nodeMap.get(node.id);
				const siblingPosition = flatNode ? flatNode.siblingIndex + 1 : 1;
				const siblingCount = flatNode ? flatNode.siblingCount : 1;

				if (renderNode) {
					const nodeAriaLabel = isScreenReaderEnabled
						? buildNodeAriaLabel(node.label, nodeState, siblingPosition, siblingCount)
						: undefined;
					const nodeAriaState = buildNodeAriaState(nodeState, selectionMode);

					return (
						<Box
							key={node.id}
							aria-role="listitem"
							{...(nodeAriaState && {'aria-state': nodeAriaState})}
						>
							{nodeAriaLabel === undefined || nodeAriaLabel === '' ? null : <Text aria-label={nodeAriaLabel} />}
							{renderNode({node, state: nodeState})}
						</Box>
					);
				}

				return (
					<TreeViewNode
						key={node.id}
						node={node}
						nodeState={nodeState}
						selectionMode={selectionMode}
						styles={styles}
						isScreenReaderEnabled={isScreenReaderEnabled}
						siblingPosition={siblingPosition}
						siblingCount={siblingCount}
					/>
				);
			})}
			{state.hasScrollDown
				? <Text {...styles.scrollIndicator()} aria-label={`${state.visibleCount - state.viewportToIndex} more items below`}>
					{'  \u{2193} '}{state.visibleCount - state.viewportToIndex}{' more below'}
				</Text>
				: null}
		</Box>
	);
}
