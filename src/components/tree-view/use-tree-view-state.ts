import process from 'node:process';
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
} from 'react';
import {type TreeNode, type TreeNodeState, type SelectionMode} from '../../types.js';
import {TreeNodeMap} from '../../tree-node-map.js';

// ─── State ──────────────────────────────────────────────────────────────────

export type State<T> = {
	nodeMap: TreeNodeMap<T>;
	expandedIds: Set<string>;
	visibleIds: string[];
	/**
	O(1) lookup from node ID to index in visibleIds.
	*/
	visibleIdIndex: Map<string, number>;
	focusedId: string | undefined;
	visibleNodeCount: number;
	viewportFromIndex: number;
	viewportToIndex: number;
	selectionMode: SelectionMode;
	selectedIds: Set<string>;
	previousSelectedIds: Set<string>;
	previousExpandedIds: Set<string>;
	loadingIds: Set<string>;
};

// ─── Set comparison ──────────────────────────────────────────────────────────

function areSetsEqual(
	a: ReadonlySet<string>,
	b: ReadonlySet<string>,
): boolean {
	if (a === b) {
		return true;
	}

	if (a.size !== b.size) {
		return false;
	}

	for (const value of a) {
		if (!b.has(value)) {
			return false;
		}
	}

	return true;
}

// ─── Focus recovery helper ───────────────────────────────────────────────────

/**
 When a change hides the focused node, find the nearest ancestor that is
 still visible so focus does not get stranded on an invisible node. Falls
 back to the first visible node.
 */
function recoverFocus<T>(
	state: State<T>,
	newVisible: string[],
	newVisibleSet: ReadonlySet<string>,
): string | undefined {
	if (state.focusedId === undefined || newVisibleSet.has(state.focusedId)) {
		return state.focusedId;
	}

	let ancestorId = state.nodeMap.get(state.focusedId)?.parentId;
	while (ancestorId !== undefined) {
		if (newVisibleSet.has(ancestorId)) {
			return ancestorId;
		}

		ancestorId = state.nodeMap.get(ancestorId)?.parentId;
	}

	return newVisible[0];
}

// ─── Actions ────────────────────────────────────────────────────────────────

export type Action<T> =
	| {type: 'focus-next'}
	| {type: 'focus-previous'}
	| {type: 'focus-first'}
	| {type: 'focus-last'}
	| {type: 'focus-page-down'}
	| {type: 'focus-page-up'}
	| {type: 'set-expanded'; expandedIds: ReadonlySet<string>}
	| {type: 'set-selected'; selectedIds: ReadonlySet<string>}
	| {type: 'set-focused'; focusedId: string}
	| {type: 'expand'}
	| {type: 'expand-node'; nodeId: string}
	| {type: 'collapse'}
	| {type: 'collapse-node'; nodeId: string}
	| {type: 'toggle-expanded'}
	| {type: 'expand-all'}
	| {type: 'collapse-all'}
	| {type: 'select'}
	| {type: 'focus-parent'}
	| {type: 'focus-first-child'}
	| {type: 'set-loading'; nodeId: string; isLoading: boolean}
	| {type: 'set-children-error'; nodeId: string}
	| {type: 'insert-children'; parentId: string; children: Array<TreeNode<T>>}
	| {type: 'reset'; state: State<T>};

// ─── Index helper ──────────────────────────────────────────────────────────

function buildVisibleIdIndex(visibleIds: string[]): Map<string, number> {
	const map = new Map<string, number>();
	for (const [index, visibleId] of visibleIds.entries()) {
		map.set(visibleId!, index);
	}

	return map;
}

// ─── Viewport helper ────────────────────────────────────────────────────────

function adjustViewport<T>(
	state: State<T>,
	targetIndex: number,
): {viewportFromIndex: number; viewportToIndex: number} {
	if (state.visibleNodeCount >= state.visibleIds.length) {
		return {viewportFromIndex: 0, viewportToIndex: state.visibleIds.length};
	}

	let from = state.viewportFromIndex;
	let to = state.viewportToIndex;

	// Scroll down: target is at or past the bottom of viewport
	if (targetIndex >= to) {
		to = targetIndex + 1;
		from = to - state.visibleNodeCount;
	}

	// Scroll up: target is before the top of viewport
	if (targetIndex < from) {
		from = targetIndex;
		to = from + state.visibleNodeCount;
	}

	return {
		viewportFromIndex: Math.max(0, from),
		viewportToIndex: Math.min(state.visibleIds.length, to),
	};
}

function adjustViewportForNewVisible<T>(
	state: State<T>,
	newVisible: string[],
): {viewportFromIndex: number; viewportToIndex: number} {
	if (state.visibleNodeCount >= newVisible.length) {
		return {viewportFromIndex: 0, viewportToIndex: newVisible.length};
	}

	// Keep the focused node in the viewport
	const focusedIndex = state.focusedId === undefined || state.focusedId === ''
		? -1
		: newVisible.indexOf(state.focusedId);

	if (focusedIndex < 0) {
		return {
			viewportFromIndex: 0,
			viewportToIndex: Math.min(state.visibleNodeCount, newVisible.length),
		};
	}

	let from = state.viewportFromIndex;
	let to = state.viewportToIndex;

	// Clamp to new bounds
	to = Math.min(to, newVisible.length);
	from = Math.max(0, to - state.visibleNodeCount);
	// Refill to capacity when the list grew past a window that was smaller
	// than visibleNodeCount (e.g. 3 roots, then a root with many children).
	to = Math.min(newVisible.length, from + state.visibleNodeCount);

	// Ensure focused node is visible
	if (focusedIndex >= to) {
		to = focusedIndex + 1;
		from = to - state.visibleNodeCount;
	}

	if (focusedIndex < from) {
		from = focusedIndex;
		to = from + state.visibleNodeCount;
	}

	return {
		viewportFromIndex: Math.max(0, from),
		viewportToIndex: Math.min(newVisible.length, to),
	};
}

// ─── Reducer ────────────────────────────────────────────────────────────────

export function reducer<T>(state: State<T>, action: Action<T>): State<T> {
	switch (action.type) {
		case 'focus-next': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const index = state.visibleIdIndex.get(state.focusedId) ?? -1;
			if (index < 0 || index >= state.visibleIds.length - 1) {
				return state;
			}

			const nextId = state.visibleIds[index + 1]!;
			return {
				...state,
				focusedId: nextId,
				...adjustViewport(state, index + 1),
			};
		}

		case 'focus-previous': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const index = state.visibleIdIndex.get(state.focusedId) ?? -1;
			if (index <= 0) {
				return state;
			}

			const previousId = state.visibleIds[index - 1]!;
			return {
				...state,
				focusedId: previousId,
				...adjustViewport(state, index - 1),
			};
		}

		case 'focus-first': {
			if (state.visibleIds.length === 0) {
				return state;
			}

			return {
				...state,
				focusedId: state.visibleIds[0],
				viewportFromIndex: 0,
				viewportToIndex: Math.min(
					state.visibleNodeCount,
					state.visibleIds.length,
				),
			};
		}

		case 'focus-last': {
			if (state.visibleIds.length === 0) {
				return state;
			}

			const lastIndex = state.visibleIds.length - 1;
			return {
				...state,
				focusedId: state.visibleIds[lastIndex],
				...adjustViewport(state, lastIndex),
			};
		}

		case 'focus-page-down': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const index = state.visibleIdIndex.get(state.focusedId) ?? -1;
			if (index < 0) {
				return state;
			}

			const pageSize = Math.max(
				1,
				state.viewportToIndex - state.viewportFromIndex,
			);
			const targetIndex = Math.min(
				state.visibleIds.length - 1,
				index + pageSize,
			);
			if (targetIndex === index) {
				return state;
			}

			return {
				...state,
				focusedId: state.visibleIds[targetIndex],
				...adjustViewport(state, targetIndex),
			};
		}

		case 'focus-page-up': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const index = state.visibleIdIndex.get(state.focusedId) ?? -1;
			if (index < 0) {
				return state;
			}

			const pageSize = Math.max(
				1,
				state.viewportToIndex - state.viewportFromIndex,
			);
			const targetIndex = Math.max(0, index - pageSize);
			if (targetIndex === index) {
				return state;
			}

			return {
				...state,
				focusedId: state.visibleIds[targetIndex],
				...adjustViewport(state, targetIndex),
			};
		}

		case 'set-focused': {
			const index = state.visibleIdIndex.get(action.focusedId) ?? -1;
			if ((index < 0) || (action.focusedId === state.focusedId)) {
				return state;
			}

			return {
				...state,
				focusedId: action.focusedId,
				...adjustViewport(state, index),
			};
		}

		case 'set-expanded': {
			if (areSetsEqual(action.expandedIds, state.expandedIds)) {
				return state;
			}

			const newExpanded = new Set(action.expandedIds);
			const newVisible = state.nodeMap.getVisibleIds(newExpanded);
			const newVisibleSet = new Set(newVisible);
			// Collapse-focus invariant: if this expanded-set change hid the
			// focused node, move focus to the nearest still-visible ancestor
			// so navigation does not freeze on an invisible node.
			const newFocusedId = recoverFocus(state, newVisible, newVisibleSet);
			return {
				...state,
				focusedId: newFocusedId,
				// Mark previous === current so the intent callback does not
				// re-fire for a controlled-prop reconciliation.
				previousExpandedIds: newExpanded,
				expandedIds: newExpanded,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				...adjustViewportForNewVisible(
					{...state, focusedId: newFocusedId, visibleIds: newVisible},
					newVisible,
				),
			};
		}

		case 'set-selected': {
			if (areSetsEqual(action.selectedIds, state.selectedIds)) {
				return state;
			}

			const newSelected = new Set(action.selectedIds);
			return {
				...state,
				// Mark previous === current so the intent callback does not
				// re-fire for a controlled-prop reconciliation.
				previousSelectedIds: newSelected,
				selectedIds: newSelected,
			};
		}

		case 'expand': {
			return state.focusedId === undefined || state.focusedId === '' ? state : reducer(state, {type: 'expand-node', nodeId: state.focusedId});
		}

		case 'expand-node': {
			const {nodeId} = action;
			const flat = state.nodeMap.get(nodeId);
			if (!flat?.hasChildren || state.expandedIds.has(nodeId)) {
				return state;
			}

			const newExpanded = new Set(state.expandedIds);
			newExpanded.add(nodeId);
			const newVisible = state.nodeMap.getVisibleIds(newExpanded);
			return {
				...state,
				previousExpandedIds: state.expandedIds,
				expandedIds: newExpanded,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				...adjustViewportForNewVisible(
					{...state, visibleIds: newVisible},
					newVisible,
				),
			};
		}

		case 'collapse': {
			return state.focusedId === undefined || state.focusedId === '' ? state : reducer(state, {type: 'collapse-node', nodeId: state.focusedId});
		}

		case 'collapse-node': {
			const {nodeId} = action;
			if (!state.expandedIds.has(nodeId)) {
				return state;
			}

			const newExpanded = new Set(state.expandedIds);
			newExpanded.delete(nodeId);
			const newVisible = state.nodeMap.getVisibleIds(newExpanded);

			// Collapse-focus invariant: if the focused node is a descendant
			// of the collapsed node, move focus to the collapsed node.
			let newFocusedId = state.focusedId;
			if (
				newFocusedId !== undefined &&
				newFocusedId !== nodeId &&
				state.nodeMap.isDescendantOf(newFocusedId, nodeId)
			) {
				newFocusedId = nodeId;
			}

			return {
				...state,
				focusedId: newFocusedId,
				previousExpandedIds: state.expandedIds,
				expandedIds: newExpanded,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				...adjustViewportForNewVisible(
					{...state, focusedId: newFocusedId, visibleIds: newVisible},
					newVisible,
				),
			};
		}

		case 'toggle-expanded': {
			return state.focusedId === undefined || state.focusedId === ''
				? state
				: reducer(state, {type: state.expandedIds.has(state.focusedId) ? 'collapse' : 'expand'});
		}

		case 'expand-all': {
			const allParentIds = new Set<string>();
			for (const [id, flat] of state.nodeMap.entries()) {
				// Skip unloaded lazy (isParent) nodes: expanding them here would
				// show an empty expanded node without ever calling loadChildren.
				if (flat.childrenIds.length > 0) {
					allParentIds.add(id);
				}
			}

			const newVisible = state.nodeMap.getVisibleIds(allParentIds);
			return {
				...state,
				previousExpandedIds: state.expandedIds,
				expandedIds: allParentIds,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				...adjustViewportForNewVisible(
					{...state, visibleIds: newVisible},
					newVisible,
				),
			};
		}

		case 'collapse-all': {
			const newExpanded = new Set<string>();
			const newVisible = state.nodeMap.getVisibleIds(newExpanded);
			return {
				...state,
				previousExpandedIds: state.expandedIds,
				expandedIds: newExpanded,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				focusedId: newVisible[0],
				viewportFromIndex: 0,
				viewportToIndex: Math.min(
					state.visibleNodeCount,
					newVisible.length,
				),
			};
		}

		case 'select': {
			if (state.focusedId === undefined || state.focusedId === '' || (state.selectionMode === 'none')) {
				return state;
			}

			if (state.selectionMode === 'single') {
				const newSelected = new Set<string>([state.focusedId]);
				return {
					...state,
					previousSelectedIds: state.selectedIds,
					selectedIds: newSelected,
				};
			}

			// 'multiple': toggle
			const newSelected = new Set(state.selectedIds);
			if (newSelected.has(state.focusedId)) {
				newSelected.delete(state.focusedId);
			} else {
				newSelected.add(state.focusedId);
			}

			return {
				...state,
				previousSelectedIds: state.selectedIds,
				selectedIds: newSelected,
			};
		}

		case 'focus-parent': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const flat = state.nodeMap.get(state.focusedId);
			if (flat?.parentId === undefined || flat.parentId === '') {
				return state;
			}

			const parentIndex = state.visibleIdIndex.get(flat.parentId) ?? -1;
			if (parentIndex < 0) {
				return state;
			}

			return {
				...state,
				focusedId: flat.parentId,
				...adjustViewport(state, parentIndex),
			};
		}

		case 'focus-first-child': {
			if (state.focusedId === undefined || state.focusedId === '') {
				return state;
			}

			const flat = state.nodeMap.get(state.focusedId);
			if (!flat || flat.childrenIds.length === 0 || !state.expandedIds.has(state.focusedId)) {
				return state;
			}

			const firstChildId = flat.childrenIds[0]!;
			const childIndex = state.visibleIdIndex.get(firstChildId) ?? -1;
			if (childIndex < 0) {
				return state;
			}

			return {
				...state,
				focusedId: firstChildId,
				...adjustViewport(state, childIndex),
			};
		}

		case 'set-loading': {
			const newLoading = new Set(state.loadingIds);
			if (action.isLoading) {
				newLoading.add(action.nodeId);
			} else {
				newLoading.delete(action.nodeId);
			}

			return {...state, loadingIds: newLoading};
		}

		case 'set-children-error': {
			const newLoading = new Set(state.loadingIds);
			newLoading.delete(action.nodeId);
			return {...state, loadingIds: newLoading};
		}

		case 'insert-children': {
			const parentFlat = state.nodeMap.get(action.parentId);
			if (!parentFlat) {
				return state;
			}

			let newNodeMap: TreeNodeMap<T>;
			try {
				newNodeMap = state.nodeMap.withChildren(
					action.parentId,
					action.children,
				);
			} catch {
				// Invalid children (duplicate id). The async loader validates
				// before dispatching and reports via onLoadError; this guard
				// only covers a race where two loads resolve in the same tick
				// with conflicting ids. Throwing here would crash the render.
				return state;
			}

			const newVisible = newNodeMap.getVisibleIds(state.expandedIds);
			return {
				...state,
				nodeMap: newNodeMap,
				visibleIds: newVisible,
				visibleIdIndex: buildVisibleIdIndex(newVisible),
				// The parent may already be expanded, in which case the follow-up
				// expandNode is a no-op and would leave the viewport stale.
				...adjustViewportForNewVisible(
					{...state, visibleIds: newVisible},
					newVisible,
				),
			};
		}

		case 'reset': {
			return action.state;
		}

		default: {
			return state;
		}
	}
}

// ─── Default state factory ──────────────────────────────────────────────────

export type CreateDefaultStateProps<T> = {
	data: Array<TreeNode<T>>;
	selectionMode: SelectionMode;
	defaultExpanded?: ReadonlySet<string> | 'all' | undefined;
	defaultSelected?: ReadonlySet<string> | undefined;
	visibleNodeCount: number;
	/**
	Initial focused node (controlled `focusedId`); falls back to first node.
	*/
	focusedId?: string | undefined;
};

export function createDefaultState<T>({
	data,
	selectionMode,
	defaultExpanded,
	defaultSelected,
	visibleNodeCount,
	focusedId,
}: CreateDefaultStateProps<T>): State<T> {
	const nodeMap = new TreeNodeMap(data);

	let expandedIds: Set<string>;
	if (defaultExpanded === 'all') {
		expandedIds = new Set<string>();
		for (const [id, flat] of nodeMap.entries()) {
			if (flat.childrenIds.length > 0) {
				expandedIds.add(id);
			}
		}
	} else if (defaultExpanded) {
		expandedIds = new Set(defaultExpanded);
	} else {
		expandedIds = new Set();
	}

	const visibleIds = nodeMap.getVisibleIds(expandedIds);
	const selectedIds =
		selectionMode !== 'none' && defaultSelected
			? new Set(defaultSelected)
			: new Set<string>();

	const nodeCount = Math.min(visibleNodeCount, visibleIds.length);

	const initialFocusedId =
		focusedId !== undefined && visibleIds.includes(focusedId)
			? focusedId
			: visibleIds[0];

	return {
		nodeMap,
		expandedIds,
		visibleIds,
		visibleIdIndex: buildVisibleIdIndex(visibleIds),
		focusedId: initialFocusedId,
		visibleNodeCount,
		viewportFromIndex: 0,
		viewportToIndex: nodeCount,
		selectionMode,
		selectedIds,
		previousSelectedIds: selectedIds,
		previousExpandedIds: expandedIds,
		loadingIds: new Set(),
	};
}

// ─── Public hook types ──────────────────────────────────────────────────────

export type UseTreeViewStateProps<T = Record<string, unknown>> = {
	data: Array<TreeNode<T>>;
	selectionMode?: SelectionMode;
	defaultExpanded?: ReadonlySet<string> | 'all' | undefined;
	defaultSelected?: ReadonlySet<string> | undefined;
	/**
	Controlled expanded set. When provided, the tree is controlled.
	*/
	expanded?: ReadonlySet<string> | undefined;
	/**
	Controlled selected set. When provided, selection is controlled.
	*/
	selected?: ReadonlySet<string> | undefined;
	/**
	Controlled focused node ID. When provided, focus is controlled.
	*/
	focusedId?: string | undefined;
	visibleNodeCount?: number | undefined;
	onFocusChange?: ((nodeId: string) => void) | undefined;
	onExpandChange?: ((expandedIds: ReadonlySet<string>) => void) | undefined;
	onSelectChange?: ((selectedIds: ReadonlySet<string>) => void) | undefined;
};

export type TreeViewState<T = Record<string, unknown>> = {
	focusedId: string | undefined;
	expandedIds: ReadonlySet<string>;
	selectedIds: ReadonlySet<string>;
	viewportNodes: Array<{node: TreeNode<T>; state: TreeNodeState}>;
	visibleCount: number;
	hasScrollUp: boolean;
	hasScrollDown: boolean;
	viewportFromIndex: number;
	viewportToIndex: number;
	loadingIds: ReadonlySet<string>;
	nodeMap: TreeNodeMap<T>;
	focusNext: () => void;
	focusPrevious: () => void;
	focusFirst: () => void;
	focusLast: () => void;
	focusPageDown: () => void;
	focusPageUp: () => void;
	expand: () => void;
	expandNode: (nodeId: string) => void;
	collapse: () => void;
	collapseNode: (nodeId: string) => void;
	toggleExpanded: () => void;
	expandAll: () => void;
	collapseAll: () => void;
	select: () => void;
	focusParent: () => void;
	focusFirstChild: () => void;
	setLoading: (nodeId: string, isLoading: boolean) => void;
	setChildrenError: (nodeId: string) => void;
	insertChildren: (
		parentId: string,
		children: Array<TreeNode<T>>,
	) => void;
};

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useTreeViewState<T = Record<string, unknown>>({
	data,
	selectionMode = 'none',
	defaultExpanded,
	defaultSelected,
	expanded,
	selected,
	focusedId,
	visibleNodeCount = Infinity,
	onFocusChange,
	onExpandChange,
	onSelectChange,
}: UseTreeViewStateProps<T>): TreeViewState<T> {
	// Controlled props win over their uncontrolled defaults for initial state.
	const initialExpanded = expanded ?? defaultExpanded;
	const initialSelected = selected ?? defaultSelected;

	const [state, dispatch] = useReducer(
		reducer<T>,
		{
			data,
			selectionMode,
			defaultExpanded: initialExpanded,
			defaultSelected: initialSelected,
			visibleNodeCount,
			focusedId,
		},
		createDefaultState<T>,
	);

	// Detect data changes and reset
	const [lastData, setLastData] = useState(data);
	if (data !== lastData) {
		dispatch({
			type: 'reset',
			state: createDefaultState({
				data,
				selectionMode,
				defaultExpanded: initialExpanded,
				defaultSelected: initialSelected,
				visibleNodeCount,
				focusedId,
			}),
		});
		setLastData(data);
	}

	// When a focus change originates from a controlled-prop reconciliation
	// (not user intent), skip firing onFocusChange for it.
	const suppressFocusReportRef = useRef(false);

	// Remember the last controlled focusedId we warned about (hidden/unknown
	// node) so the dev warning fires at most once per distinct value.
	const warnedFocusRef = useRef<string | undefined>(undefined);

	// Store callbacks in refs to avoid infinite loops when consumers
	// pass inline functions (new reference every render). Synced in a layout
	// effect declared before the effects below, so they always see the latest.
	const onFocusChangeRef = useRef(onFocusChange);
	const onExpandChangeRef = useRef(onExpandChange);
	const onSelectChangeRef = useRef(onSelectChange);
	useLayoutEffect(() => {
		onFocusChangeRef.current = onFocusChange;
		onExpandChangeRef.current = onExpandChange;
		onSelectChangeRef.current = onSelectChange;
	});

	// Fire callbacks on state changes (skip initial mount for onFocusChange)
	const isInitialMountRef = useRef(true);
	useEffect(() => {
		if (isInitialMountRef.current) {
			isInitialMountRef.current = false;
			return;
		}

		if (suppressFocusReportRef.current) {
			suppressFocusReportRef.current = false;
			return;
		}

		if (state.focusedId !== undefined && state.focusedId !== '') {
			onFocusChangeRef.current?.(state.focusedId);
		}
	}, [state.focusedId]);

	useEffect(() => {
		if (state.expandedIds !== state.previousExpandedIds) {
			onExpandChangeRef.current?.(state.expandedIds);
		}
	}, [state.expandedIds, state.previousExpandedIds]);

	useEffect(() => {
		if (state.selectedIds !== state.previousSelectedIds) {
			onSelectChangeRef.current?.(state.selectedIds);
		}
	}, [state.selectedIds, state.previousSelectedIds]);

	// ── Controlled-prop reconciliation ──
	// When a controlled prop is provided, keep internal state in sync with it.
	// User actions still update state optimistically and report intent via the
	// callbacks above; if the parent does not accept the intent (prop unchanged)
	// these effects revert internal state so the prop stays authoritative.
	useEffect(() => {
		if (expanded !== undefined && !areSetsEqual(expanded, state.expandedIds)) {
			dispatch({type: 'set-expanded', expandedIds: expanded});
		}
	}, [expanded, state.expandedIds]);

	useEffect(() => {
		if (selected !== undefined && !areSetsEqual(selected, state.selectedIds)) {
			dispatch({type: 'set-selected', selectedIds: selected});
		}
	}, [selected, state.selectedIds]);

	useEffect(() => {
		if (focusedId === undefined || focusedId === state.focusedId) {
			return;
		}

		// Only reconcile toward a focusedId that is actually visible. If we
		// armed the suppress flag and dispatched for a hidden/unknown node,
		// set-focused would no-op, state.focusedId would never change, and the
		// flag would stay stuck true — permanently swallowing every subsequent
		// onFocusChange.
		if (state.visibleIdIndex.has(focusedId)) {
			suppressFocusReportRef.current = true;
			dispatch({type: 'set-focused', focusedId});
			return;
		}

		// Controlled focusedId points at a node that cannot be focused. Warn
		// once (dev only) rather than silently ignoring it.
		if (
			process.env['NODE_ENV'] === 'production' ||
			warnedFocusRef.current === focusedId
		) {
			return;
		}

		warnedFocusRef.current = focusedId;
		const isExists = state.nodeMap.get(focusedId) !== undefined;
		console.warn(
			`ink-tree-view: controlled focusedId "${focusedId}" ${
				isExists
					? 'is not currently visible (it is inside a collapsed node)'
					: 'is not a node in the tree'
			}; the focus prop is ignored until the node becomes visible.`,
		);
	}, [focusedId, state.focusedId, state.visibleIdIndex, state.nodeMap]);

	// Compute viewportNodes from state
	const viewportNodes = useMemo(() => state.visibleIds
		.slice(state.viewportFromIndex, state.viewportToIndex)
		.map(id => {
			const flat = state.nodeMap.get(id)!;
			return {
				node: flat.node,
				state: {
					isFocused: id === state.focusedId,
					isExpanded: state.expandedIds.has(id),
					isSelected: state.selectedIds.has(id),
					depth: flat.depth,
					hasChildren: flat.hasChildren,
					isLoading: state.loadingIds.has(id),
				} satisfies TreeNodeState,
			};
		}), [
		state.visibleIds,
		state.viewportFromIndex,
		state.viewportToIndex,
		state.focusedId,
		state.expandedIds,
		state.selectedIds,
		state.nodeMap,
		state.loadingIds,
	]);

	const focusNext = useCallback(() => {
		dispatch({type: 'focus-next'});
	}, []);
	const focusPrevious = useCallback(() => {
		dispatch({type: 'focus-previous'});
	}, []);
	const focusFirst = useCallback(() => {
		dispatch({type: 'focus-first'});
	}, []);
	const focusLast = useCallback(() => {
		dispatch({type: 'focus-last'});
	}, []);
	const focusPageDown = useCallback(() => {
		dispatch({type: 'focus-page-down'});
	}, []);
	const focusPageUp = useCallback(() => {
		dispatch({type: 'focus-page-up'});
	}, []);
	const expand = useCallback(() => {
		dispatch({type: 'expand'});
	}, []);
	const expandNode = useCallback((nodeId: string) => {
		dispatch({type: 'expand-node', nodeId});
	}, []);
	const collapse = useCallback(() => {
		dispatch({type: 'collapse'});
	}, []);
	const collapseNode = useCallback((nodeId: string) => {
		dispatch({type: 'collapse-node', nodeId});
	}, []);
	const toggleExpanded = useCallback(() => {
		dispatch({type: 'toggle-expanded'});
	}, []);
	const expandAll = useCallback(() => {
		dispatch({type: 'expand-all'});
	}, []);
	const collapseAll = useCallback(() => {
		dispatch({type: 'collapse-all'});
	}, []);
	const select = useCallback(() => {
		dispatch({type: 'select'});
	}, []);
	const focusParent = useCallback(() => {
		dispatch({type: 'focus-parent'});
	}, []);
	const focusFirstChild = useCallback(() => {
		dispatch({type: 'focus-first-child'});
	}, []);
	const setLoading = useCallback((nodeId: string, isLoading: boolean) => {
		dispatch({type: 'set-loading', nodeId, isLoading});
	}, []);
	const setChildrenError = useCallback((nodeId: string) => {
		dispatch({type: 'set-children-error', nodeId});
	}, []);
	const insertChildren = useCallback((parentId: string, children: Array<TreeNode<T>>) => {
		dispatch({type: 'insert-children', parentId, children});
	}, []);

	return {
		focusedId: state.focusedId,
		expandedIds: state.expandedIds,
		selectedIds: state.selectedIds,
		viewportNodes,
		visibleCount: state.visibleIds.length,
		hasScrollUp: state.viewportFromIndex > 0,
		hasScrollDown: state.viewportToIndex < state.visibleIds.length,
		viewportFromIndex: state.viewportFromIndex,
		viewportToIndex: state.viewportToIndex,
		loadingIds: state.loadingIds,
		nodeMap: state.nodeMap,
		focusNext,
		focusPrevious,
		focusFirst,
		focusLast,
		focusPageDown,
		focusPageUp,
		expand,
		expandNode,
		collapse,
		collapseNode,
		toggleExpanded,
		expandAll,
		collapseAll,
		select,
		focusParent,
		focusFirstChild,
		setLoading,
		setChildrenError,
		insertChildren,
	};
}
