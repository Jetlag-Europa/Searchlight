import { CATALOGUE } from "@/lib/creator/catalogue";

/** The `list` of a field for a question's name. */
export const QUESTION_NAMES = "question-names";

/** The usual ones, to choose from while typing. */
export const QuestionNames = () => (
  <datalist id={QUESTION_NAMES}>
    {CATALOGUE.map((c) => (
      <option key={c.id} value={c.name} />
    ))}
  </datalist>
);
