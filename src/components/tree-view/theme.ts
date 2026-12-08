import {type BoxProps, type TextProps} from 'ink';

type StyleFunctionProps = {
	isFocused?: boolean;
	isExpanded?: boolean;
	isSelected?: boolean;
	depth?: number;
	hasChildren?: boolean;
	isLoading?: boolean;
};

const theme = {
	styles: {
		container: (): BoxProps => ({
			flexDirection: 'column' as const,
		}),
		node: ({isFocused}: StyleFunctionProps): BoxProps => ({
			gap: 1,
			paddingLeft: isFocused ? 0 : 2,
		}),
		indent: ({depth = 0}: StyleFunctionProps): BoxProps => ({
			width: depth * 2,
		}),
		focusIndicator: (): TextProps => ({
			color: 'blue',
		}),
		expandIndicator: (_props: StyleFunctionProps): TextProps => ({
			color: 'gray',
		}),
		label({isFocused, isSelected}: StyleFunctionProps): TextProps {
			let color: string | undefined;
			if (isSelected) {
				color = 'green';
			}

			if (isFocused) {
				color = 'blue';
			}

			return {...(color !== undefined && {color})};
		},
		selectedIndicator: (): TextProps => ({
			color: 'green',
		}),
		loadingIndicator: (): TextProps => ({
			color: 'yellow',
		}),
		scrollIndicator: (): TextProps => ({
			dimColor: true,
		}),
	},
};

export default theme;
export type Theme = typeof theme;
