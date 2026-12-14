export interface ScrollToTextPayload {
  interactionIndex: number;
  searchQuery: string;
}

export interface SearchResult {
  interactionIndex: number;
  matchType: 'question' | 'response' | 'both';
  highlightTitle: string;
  snippetParts: SnippetPart[];
  questionId: string | undefined;
  responsePreview?: string;
  questionParts?: SnippetPart[];
}
export interface SnippetPart {
  text: string;
  highlight: boolean;
}
