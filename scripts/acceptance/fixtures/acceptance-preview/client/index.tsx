// The acceptance run's `file.preview` filler: it gets the spot's props (the file's path and media type) as `props` and draws the
// file's name and type, nothing else. TSX importing React only.
export function ImagePreview({ props }: { props: { path: string; mediaType: string } }) {
  const name = props.path.split("/").at(-1) ?? props.path;
  return (
    <div data-acceptance-preview="main" data-media-type={props.mediaType}>
      {name} ({props.mediaType})
    </div>
  );
}

// The `file.open` filler: the spot's props are the file's path and extension; it draws the way in the Files panel offers for a file
// type with no preview. TSX importing React only; it holds no capability, so it only draws the button.
export function OpenInPanel({ props }: { props: { path: string; extension: string } }) {
  return (
    <button type="button" data-acceptance-open={props.extension} data-path={props.path}>
      Open in Acceptance panel
    </button>
  );
}
