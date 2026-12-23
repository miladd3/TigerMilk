import type { Question } from './types.ts'

// Questions are kept in the talk as a block of an agent's message, like a task draft.
export const writeQuestions = (questions: Question[]) => `\`\`\`\`tigermilk-questions\n${JSON.stringify(questions)}\n\`\`\`\``

export function readQuestions(reply: string): Question[] | undefined {
  const m = reply.match(/^````(?:tigermilk|factory)-questions\n(.+)\n````$/)
  try {
    return m ? JSON.parse(m[1]) : undefined
  } catch {
    return undefined
  }
}
