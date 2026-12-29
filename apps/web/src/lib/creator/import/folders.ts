import {
  type ImportedFolder,
  type ImportedRawFeature,
  SUBFOLDER,
} from "@/lib/creator/import/parsed";
import { isTelling } from "@/lib/creator/import/subjects";

/** A folder with the placemarks right in it and its own folders. */
export interface FolderNode {
  name: string;
  features: ImportedRawFeature[];
  folders: FolderNode[];
}

/** All that is in a folder, each with the name of the subfolder it was in. */
const allIn = ({ features, folders }: FolderNode): ImportedRawFeature[] => [
  ...features,
  ...folders.flatMap((folder) =>
    allIn(folder).map((f) => ({
      ...f,
      attributes: { ...f.attributes, [SUBFOLDER]: folder.name },
    })),
  ),
];

/**
 * The folders at the top, with all that is in theirs: "Stations" with a folder
 * per line is one list. One that only holds folders and has no telling name
 * itself is a wrapper around them.
 */
export function foldersOf(root: FolderNode): ImportedFolder[] {
  const found: ImportedFolder[] = root.features.length
    ? [{ name: root.name, features: root.features }]
    : [];
  const add = (node: FolderNode) => {
    if (!node.features.length && node.folders.length && !isTelling(node.name)) {
      node.folders.forEach(add);
      return;
    }
    const features = allIn(node);
    if (features.length) found.push({ name: node.name, features });
  };
  root.folders.forEach(add);
  return found;
}
