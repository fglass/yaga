import { Alert } from "react-native";
import { useRouter } from "expo-router";
import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";
import {
    CompletedWorkout,
    Exercise,
    ExerciseCategory,
    ExerciseDef,
    ModalType,
    SET_TYPES,
    Workout,
    WorkoutTemplate,
} from "../../model/types";
import type { Set } from "../../model/types";
import { workoutProducer, ActionType } from "./workout.reducer";
import { createWorkoutViewModelCore } from "./workout.viewModel.core";
import {
    useActiveWorkout,
    useCompletedWorkouts,
    useDatabaseWriter,
    useExerciseDefs,
} from "../../model/database";
import { useWorkoutNav } from "../../model/context/WorkoutNavContext";
import { withWarning } from "../../utils/util";
import { ensureNotificationPermission } from "../../utils/notifications";
import { generateGuid } from "../../utils/guid";
import {
    getNextSetPrefill,
    prefillExerciseFromHistory,
} from "../../utils/exercisePrefill";
import * as Haptics from "expo-haptics";
import { useRestTimer } from "../../model/context/RestTimerContext";
import {
    useExerciseSetsFromCompletedWorkouts,
    useActiveWorkoutAutosave,
    useWorkoutDuration,
} from "./workout.hooks";
import { logAppleHealthWorkout } from "../../model/health";
import * as Notifications from "expo-notifications";
import {
    findPreviousFinishedSetTime,
    getSetProgress as getSetProgressForSets,
    SetProgression,
} from "./workout.calculations";
import {
    createWorkoutUndoStore,
    WorkoutUndoField,
    WorkoutUndoKey,
} from "./workout.undo";
import type { Action } from "./workout.reducer";

type ActiveProps = {
    mode?: "active";
    initialWorkout: Workout;
    onFinish: () => Promise<void>;
    onCancel: () => Promise<void>;
};

type HistoryProps = {
    mode: "history";
    initialWorkout: CompletedWorkout;
    onFinish: () => void;
    onCancel: () => void;
};

type TemplateProps = {
    mode: "template";
    initialWorkout: Workout;
    onFinish: () => void;
    onCancel: () => void;
};

type Props = ActiveProps | HistoryProps | TemplateProps;

export type VisibleSetMetric = "effort" | "time";

const DEFAULT_EFFORT_INIT_VALUE = 5;

export interface WorkoutViewModel {
    isLoading: boolean;
    workout: Workout;
    startDateLabel: string;
    workoutDurationS: number;
    hasActiveRestTimer: boolean;
    remainingRestTimeS: number;
    totalRestDurationS: number;
    exerciseDefs: Record<string, ExerciseDef>;
    visibleSetMetric: VisibleSetMetric;
    historyExerciseId: string | null;
    activeModal: ModalType;
    isHistoryMode: boolean;
    isTemplateMode: boolean;
    canSaveWorkout: boolean;
    canOpenTemplateHistory: boolean;
    isOpeningTemplateHistory: boolean;
    canUndoWorkoutEdit: boolean;
    onChangeWorkoutName: (name: string) => void;
    setActiveModal: (modalType: ModalType) => void;
    isModalActive: (modalType: ModalType) => boolean;
    onChangeWorkoutNotes: (notes: string) => void;
    onChangeExerciseNotes: (
        exerciseIdx: number,
        noteIdx: number,
        notes: string
    ) => void;
    onChangeWeight: (
        exerciseIdx: number,
        setIdx: number,
        weight: string
    ) => void;
    onChangeRep: (exerciseIdx: number, setIdx: number, reps: string) => void;
    onChangeEffortValue: (
        exerciseIdx: number,
        setIdx: number,
        effortValue: string
    ) => void;
    onCycleSetType: (exerciseIdx: number, setIdx: number) => void;
    onCycleVisibleSetMetric: () => void;
    onAdjustWeight: (
        exerciseIdx: number,
        setIdx: number,
        delta: number
    ) => void;
    onAdjustReps: (exerciseIdx: number, setIdx: number, delta: number) => void;
    onAdjustEffortValue: (
        exerciseIdx: number,
        setIdx: number,
        delta: number
    ) => void;
    onFinishSet: (
        exerciseIdx: number,
        setIdx: number,
        isFinished: boolean
    ) => void;
    onRemoveSet: (exerciseIdx: number, setIdx: number) => void;
    onAddSet: (exerciseIdx: number) => void;
    onCopyToCurrentSet: (exerciseIdx: number, setIdx: number) => void;
    onCopyPreviousSet: (exerciseIdx: number, setIdx: number) => void;
    onRemoveExerciseNote: (exerciseIdx: number, noteIdx: number) => void;
    onAddExerciseNote: (exerciseIdx: number) => void;
    isNotesExpanded: (exercise: Exercise) => boolean;
    onNoteButtonPress: (exercise: Exercise, exerciseIdx: number) => void;
    onAddExercise: (exerciseId: string) => Promise<void>;
    onOpenExerciseList: () => void;
    onRemoveExercise: (exerciseIdx: number) => void;
    onMoveExercise: (exerciseIdx: number, delta: number) => void;
    persistActiveWorkout: () => Promise<void>;
    onCreateExerciseDef: (
        name: string,
        category: ExerciseCategory
    ) => Promise<void>;
    onUpdateExerciseDef: (
        exerciseId: string,
        def: ExerciseDef
    ) => Promise<void>;
    onDeleteExerciseDef: (exerciseDefId: string) => Promise<string>;
    onMergeExerciseDefs: (
        targetExerciseDefId: string,
        sourceExerciseDefIds: string[]
    ) => Promise<void>;
    onFinishWorkout: () => Promise<void>;
    onCancelWorkout: () => Promise<void>;
    onAdjustRestTimer: (deltaS: number) => void;
    calculateSetDuration: (
        setIdx: number,
        exerciseIdx: number
    ) => string | null;
    getSetProgress: (exerciseIdx: number, setIdx: number) => SetProgression;
    onShowExerciseHistory: (exerciseId: string) => void;
    onCloseExerciseHistory: () => void;
    onSelectExerciseHistoryWorkout: (workoutId: string) => Promise<void>;
    onOpenTemplateHistory: () => Promise<void>;
    onStartWorkoutEdit: (
        exerciseIdx: number,
        setIdx: number,
        field: WorkoutUndoField
    ) => void;
    onEndWorkoutEdit: () => void;
    onRequestUndoWorkoutEdit: () => void;
}

const CALORIES_PER_HOUR = 300;

export const useWorkoutViewModel = (props: Props): WorkoutViewModel => {
    const router = useRouter();
    const { setWorkout } = useWorkoutNav();
    const isTemplateMode = props.mode === "template";
    const isHistoryMode = props.mode === "history";
    const isActiveMode = !isHistoryMode && !isTemplateMode;
    const completedWorkouts = useCompletedWorkouts();
    const { minimize: minimizeActiveWorkout } = useActiveWorkout();

    const initialWorkout = { ...(props.initialWorkout as Workout) };
    const [workout, dispatch] = useReducer(workoutProducer, initialWorkout);
    const workoutRef = useRef(workout); // Keep latest workout for core updates (SyncWorkout).

    const exerciseDefs = useExerciseDefs();
    const {
        saveActiveWorkout,
        completeWorkout,
        createExerciseDef,
        createWorkoutTemplate,
        updateExerciseDef,
        deleteExerciseDef,
        mergeExerciseDefs,
    } = useDatabaseWriter();
    const [activeModal, setActiveModal] = useState(ModalType.None);
    const [historyExerciseId, setHistoryExerciseId] = useState<string | null>(
        null
    );
    const [visibleSetMetric, setVisibleSetMetric] =
        useState<VisibleSetMetric>("effort");
    const [expandedNotes, setExpandedNotes] = useState<
        Record<string, boolean | undefined>
    >({});
    const [isOpeningTemplateHistory, setIsOpeningTemplateHistory] =
        useState(false);
    const [canUndoWorkoutEdit, setCanUndoWorkoutEdit] = useState(false);

    const restNotificationIdRef = useRef<string | null>(null);
    const restScheduleTokenRef = useRef(0);
    const undoStoreRef = useRef<ReturnType<
        typeof createWorkoutUndoStore
    > | null>(null);
    if (undoStoreRef.current == null) {
        undoStoreRef.current = createWorkoutUndoStore({
            onCanUndoChange: setCanUndoWorkoutEdit,
        });
    }
    const undoStore = undoStoreRef.current;

    const dispatchWorkoutAction = useCallback((action: Action) => {
        dispatch(action);
    }, []);

    const dispatchNonUndoableWorkoutAction = useCallback(
        (action: Action) => {
            undoStore.clear();
            dispatchWorkoutAction(action);
        },
        [dispatchWorkoutAction, undoStore]
    );

    const dispatchUndoableWorkoutAction = useCallback(
        (key: WorkoutUndoKey, action: Action) => {
            undoStore.recordEdit(key, workoutRef.current);
            workoutRef.current = workoutProducer(workoutRef.current, action);
            dispatch(action);
        },
        [undoStore]
    );

    const onStartWorkoutEdit = useCallback(() => {
        undoStore.finalizeCurrentGroup();
    }, [undoStore]);

    const onEndWorkoutEdit = useCallback(() => {
        undoStore.finalizeCurrentGroup();
    }, [undoStore]);

    const onRequestUndoWorkoutEdit = useCallback(() => {
        const previousWorkout = undoStore.popUndoWorkout();
        if (previousWorkout == null) {
            return;
        }

        workoutRef.current = previousWorkout;
        dispatch({
            type: ActionType.SyncWorkout,
            workout: previousWorkout,
        });
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }, [undoStore]);

    useEffect(() => () => undoStore.clear(), [undoStore]);

    const noopPrefill = useCallback(
        async (_exerciseId: string, exercise: Exercise) => exercise,
        []
    );
    const prefillExercise = useCallback(
        async (exerciseId: string, exercise: Exercise) => {
            if (isTemplateMode) {
                return noopPrefill(exerciseId, exercise);
            }
            return prefillExerciseFromHistory(exerciseId, exercise, {
                matchHistorySetCount: true,
            });
        },
        [isTemplateMode, noopPrefill]
    );

    const workoutCore = useMemo(
        () =>
            createWorkoutViewModelCore({
                setState: (updater) => {
                    // Sync core-updated workout into reducer state
                    const next = updater({ workout: workoutRef.current });
                    if (next.workout !== workoutRef.current) {
                        undoStore.clear();
                        workoutRef.current = next.workout;
                        dispatch({
                            type: ActionType.SyncWorkout,
                            workout: next.workout,
                        });
                    }
                },
                deps: {
                    generateGuid,
                    prefillExerciseFromHistory: prefillExercise,
                    updateExerciseDef,
                    deleteExerciseDef,
                    mergeExerciseDefs,
                },
            }),
        [
            deleteExerciseDef,
            mergeExerciseDefs,
            prefillExercise,
            undoStore,
            updateExerciseDef,
        ]
    );

    const exerciseIds = useMemo(
        () => workout.exercises.map((exercise) => exercise.exerciseId),
        [workout.exercises]
    );

    const historyEndTimestamp =
        props.mode === "history"
            ? props.initialWorkout.endTimestamp
            : undefined;
    const { historySets } = useExerciseSetsFromCompletedWorkouts({
        exerciseIds,
        nWorkouts: 1,
        isEnabled: true,
        beforeTimestamp: isHistoryMode ? historyEndTimestamp : undefined,
    });
    const previousSetsByExerciseId = useMemo(() => {
        const next: Record<string, Set[]> = {};
        for (const [exerciseId, history] of Object.entries(historySets)) {
            const sets = history?.[0]?.sets;
            if (sets && sets.length > 0) {
                next[exerciseId] = sets;
            }
        }
        return next;
    }, [historySets]);
    const cancelScheduledRestNotification = useCallback(async () => {
        if (restNotificationIdRef.current == null) {
            return;
        }

        const notificationId = restNotificationIdRef.current;
        restNotificationIdRef.current = null;
        await Notifications.cancelScheduledNotificationAsync(notificationId);
    }, []);

    const cancelRestFinishNotification = useCallback(async () => {
        restScheduleTokenRef.current += 1;
        await cancelScheduledRestNotification();
    }, [cancelScheduledRestNotification]);

    const scheduleRestFinishNotification = useCallback(
        async (endTimeMs: number) => {
            const hasPermission = await ensureNotificationPermission();
            if (!hasPermission) {
                return;
            }

            const scheduleToken = restScheduleTokenRef.current + 1;
            restScheduleTokenRef.current = scheduleToken;
            await cancelScheduledRestNotification();

            const notificationId =
                await Notifications.scheduleNotificationAsync({
                    content: {
                        title: "🕛 Rest Finished",
                        sound: "rest-finished.wav",
                    },
                    trigger: {
                        type: Notifications.SchedulableTriggerInputTypes.DATE,
                        date: new Date(endTimeMs),
                    },
                });

            // Cancel stale schedules that resolve after a newer rest update
            // E.g., on immediate timer adjust
            if (restScheduleTokenRef.current !== scheduleToken) {
                await Notifications.cancelScheduledNotificationAsync(
                    notificationId
                );
                return;
            }
            restNotificationIdRef.current = notificationId;
        },
        [cancelScheduledRestNotification]
    );

    const noop = useCallback(() => {}, []);
    const { workoutStartTime, workoutDurationS } = useWorkoutDuration({
        initialStartTimeMs: workout.startTimestamp,
        isEnabled: isActiveMode,
    });
    const {
        hasActiveRestTimer,
        remainingRestTimeS,
        totalRestDurationS,
        adjustRestTimer,
        resetRestTimer,
        cancelRestTimer,
    } = useRestTimer({
        workoutId: workout.id,
        onRestStart: isActiveMode ? scheduleRestFinishNotification : noop,
        onRestCancel: isActiveMode ? cancelRestFinishNotification : noop,
        isEnabled: isActiveMode,
    });

    useEffect(() => {
        workoutRef.current = workout;
    }, [workout]);

    const { persistActiveWorkout, flushActiveWorkoutSaves } =
        useActiveWorkoutAutosave({
            workout,
            saveActiveWorkout,
            getLatestWorkout: useCallback(() => workoutRef.current, []),
            isEnabled: isActiveMode,
        });

    useEffect(() => {
        // Executed when app is in foreground
        const onNotification = (notification: Notifications.Notification) => {
            const { title } = notification.request.content;
            Alert.alert(title || "Notification received");
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        };

        const subscription =
            Notifications.addNotificationReceivedListener(onNotification);

        return () => subscription.remove();
    }, []);

    const isLoading = Object.keys(exerciseDefs).length === 0;

    const isModalActive = (modalType: ModalType) =>
        (activeModal & modalType) === modalType;

    const onCreateExerciseDef = async (
        name: string,
        category: ExerciseCategory
    ) => {
        const exerciseId = await createExerciseDef({ name, category });
        await workoutCore.onAddExercise(exerciseId);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        setActiveModal(ModalType.ExerciseList);
    };

    const onFinishWorkout = async () => {
        if (isTemplateMode) {
            const template: WorkoutTemplate = {
                id: workout.id,
                name: workout.name,
                exercises: workout.exercises,
                notes: workout.notes,
                type: workout.type,
            };
            await createWorkoutTemplate(template);

            props.onFinish();
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            return;
        }

        if (isHistoryMode) {
            const completedWorkout = {
                ...workout,
                endTimestamp: props.initialWorkout.endTimestamp,
            };

            await completeWorkout(completedWorkout as CompletedWorkout);

            cancelRestTimer();
            props.onFinish();
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            return;
        }

        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        withWarning(
            async () => {
                const finishDate = new Date();
                const completedWorkout = {
                    ...workout,
                    id: generateGuid(),
                    endTimestamp: finishDate.getTime(),
                };

                await completeWorkout(completedWorkout as CompletedWorkout);

                const durationHours = Math.max(0, workoutDurationS / 3600);
                const calories = durationHours * CALORIES_PER_HOUR;
                await logAppleHealthWorkout({
                    startDate: new Date(workoutStartTime),
                    endDate: finishDate,
                    calories,
                    workoutType: "strength",
                });

                cancelRestTimer();
                await flushActiveWorkoutSaves();

                await props.onFinish();
                Haptics.notificationAsync(
                    Haptics.NotificationFeedbackType.Success
                );
            },
            { title: "Finish Workout", message: "Are you sure?" }
        );
    };

    const onCancelWorkout = async () => {
        if (isTemplateMode || isHistoryMode) {
            props.onCancel();
            return;
        }

        const hasFinishedSet = workout.exercises.some((exercise) =>
            exercise.sets.some((set) => set.finishTime !== undefined)
        );
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        withWarning(
            async () => {
                cancelRestTimer();
                await flushActiveWorkoutSaves();
                await props.onCancel();
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            },
            {
                title: "Cancel Workout",
                message: "Are you sure?",
                enabled: !hasFinishedSet,
            }
        );
    };

    /* Workout change handlers */

    const onChangeWorkoutName = useCallback(
        (name: string) =>
            dispatchNonUndoableWorkoutAction({
                type: ActionType.ChangeWorkoutName,
                name,
            }),
        [dispatchNonUndoableWorkoutAction]
    );

    const onChangeWorkoutNotes = useCallback(
        (notes: string) =>
            dispatchNonUndoableWorkoutAction({
                type: ActionType.ChangeWorkoutNotes,
                notes,
            }),
        [dispatchNonUndoableWorkoutAction]
    );

    const onChangeExerciseNotes = useCallback(
        (exerciseIdx: number, noteIdx: number, notes: string) =>
            dispatchNonUndoableWorkoutAction({
                type: ActionType.ChangeExerciseNote,
                exerciseIdx,
                noteIdx,
                notes,
            }),
        [dispatchNonUndoableWorkoutAction]
    );

    const onChangeWeight = useCallback(
        (exerciseIdx: number, setIdx: number, weight: string) =>
            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "weight" },
                {
                    type: ActionType.ChangeWeight,
                    exerciseIdx,
                    setIdx,
                    weight,
                }
            ),
        [dispatchUndoableWorkoutAction]
    );

    const onChangeRep = useCallback(
        (exerciseIdx: number, setIdx: number, reps: string) =>
            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "reps" },
                {
                    type: ActionType.ChangeReps,
                    exerciseIdx,
                    setIdx,
                    reps,
                }
            ),
        [dispatchUndoableWorkoutAction]
    );

    const onChangeEffortValue = useCallback(
        (exerciseIdx: number, setIdx: number, effortValue: string) =>
            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "effortValue" },
                {
                    type: ActionType.ChangeEffortValue,
                    exerciseIdx,
                    setIdx,
                    effortValue,
                }
            ),
        [dispatchUndoableWorkoutAction]
    );

    const onCycleVisibleSetMetric = useCallback(() => {
        setVisibleSetMetric((current) =>
            current === "effort" ? "time" : "effort"
        );
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }, []);

    const onCycleSetType = useCallback(
        (exerciseIdx: number, setIdx: number) => {
            const set = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (!set) {
                return;
            }

            const currentTypeIdx = SET_TYPES.indexOf(set.type);
            const nextType =
                SET_TYPES[(currentTypeIdx + 1) % SET_TYPES.length] ??
                SET_TYPES[0];

            dispatchNonUndoableWorkoutAction({
                type: ActionType.ChangeSetType,
                exerciseIdx,
                setIdx,
                setType: nextType,
            });
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        [dispatchNonUndoableWorkoutAction, workout.exercises]
    );

    const onAdjustWeight = useCallback(
        (exerciseIdx: number, setIdx: number, delta: number) => {
            const set = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (!set) {
                return;
            }

            const currentWeight = parseFloat(set.weight);
            const baseWeight = isNaN(currentWeight) ? 0 : currentWeight;
            const nextWeight = Math.max(0, baseWeight + delta);

            if (nextWeight === baseWeight) {
                return;
            }

            const formattedWeight = Number(nextWeight.toFixed(2)).toString();
            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "weight" },
                {
                    type: ActionType.ChangeWeight,
                    exerciseIdx,
                    setIdx,
                    weight: formattedWeight,
                }
            );
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        },
        [dispatchUndoableWorkoutAction, workout.exercises]
    );

    const onAdjustReps = useCallback(
        (exerciseIdx: number, setIdx: number, delta: number) => {
            const set = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (!set) {
                return;
            }

            const currentReps = Number(set.reps);
            const baseReps = isNaN(currentReps) ? 0 : currentReps;
            const nextReps = Math.max(0, baseReps + delta);

            if (nextReps === baseReps) {
                return;
            }

            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "reps" },
                {
                    type: ActionType.ChangeReps,
                    exerciseIdx,
                    setIdx,
                    reps: `${nextReps}`,
                }
            );
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        },
        [dispatchUndoableWorkoutAction, workout.exercises]
    );

    const onAdjustEffortValue = useCallback(
        (exerciseIdx: number, setIdx: number, delta: number) => {
            const set = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (!set) {
                return;
            }

            const currentEffortValue = Number.parseFloat(set.effortValue);
            const baseEffortValue = Number.isNaN(currentEffortValue)
                ? DEFAULT_EFFORT_INIT_VALUE
                : currentEffortValue;
            const nextEffortValue = Math.max(0, baseEffortValue + delta);

            if (nextEffortValue === baseEffortValue) {
                return;
            }

            const formattedEffortValue = Number(
                nextEffortValue.toFixed(2)
            ).toString();

            dispatchUndoableWorkoutAction(
                { exerciseIdx, setIdx, field: "effortValue" },
                {
                    type: ActionType.ChangeEffortValue,
                    exerciseIdx,
                    setIdx,
                    effortValue: formattedEffortValue,
                }
            );

            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        },
        [dispatchUndoableWorkoutAction, workout.exercises]
    );

    const onFinishSet = useCallback(
        (exerciseIdx: number, setIdx: number, isFinished: boolean) => {
            dispatchNonUndoableWorkoutAction({
                type: ActionType.FinishSet,
                exerciseIdx,
                setIdx,
                isFinished,
            });
            if (isFinished && isActiveMode) {
                resetRestTimer();
            }
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
        [dispatchNonUndoableWorkoutAction, isActiveMode, resetRestTimer]
    );

    const onRemoveSet = useCallback(
        (exerciseIdx: number, setIdx: number) => {
            const set = workout.exercises[exerciseIdx]?.sets[setIdx];
            const shouldSkipWarning =
                set == null || set.finishTime === undefined;

            withWarning(
                () => {
                    dispatchNonUndoableWorkoutAction({
                        type: ActionType.RemoveSet,
                        exerciseIdx,
                        setIdx,
                    });
                    Haptics.notificationAsync(
                        Haptics.NotificationFeedbackType.Success
                    );
                },
                {
                    title: "Remove Set",
                    message: "Are you sure?",
                    enabled: shouldSkipWarning,
                }
            );
        },
        [dispatchNonUndoableWorkoutAction, workout]
    );

    const onAddSet = useCallback(
        (exerciseIdx: number) => {
            const exercise = workout.exercises[exerciseIdx];
            if (!exercise) {
                return;
            }

            const prefillSet = isTemplateMode
                ? undefined
                : getNextSetPrefill(
                      exercise.sets,
                      previousSetsByExerciseId[exercise.exerciseId]
                  );

            dispatchNonUndoableWorkoutAction({
                type: ActionType.AddSet,
                exerciseIdx,
                prefillSet,
            });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
        [
            dispatchNonUndoableWorkoutAction,
            isTemplateMode,
            previousSetsByExerciseId,
            workout.exercises,
        ]
    );

    const onCopyToCurrentSet = useCallback(
        (exerciseIdx: number, setIdx: number) => {
            const sourceSet = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (sourceSet?.finishTime === undefined) {
                return;
            }

            const hasCurrentSet =
                workout.exercises[exerciseIdx]?.sets.some(
                    (set) => set.finishTime === undefined
                ) ?? false;
            if (!hasCurrentSet) {
                return;
            }

            dispatchNonUndoableWorkoutAction({
                type: ActionType.CopyToCurrentSet,
                exerciseIdx,
                setIdx,
            });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
        [dispatchNonUndoableWorkoutAction, workout.exercises]
    );

    const onCopyPreviousSet = useCallback(
        (exerciseIdx: number, setIdx: number) => {
            const sourceSet = workout.exercises[exerciseIdx]?.sets[setIdx - 1];
            const targetSet = workout.exercises[exerciseIdx]?.sets[setIdx];
            if (sourceSet == null || targetSet == null) {
                return;
            }

            dispatchNonUndoableWorkoutAction({
                type: ActionType.CopyPreviousSet,
                exerciseIdx,
                setIdx,
            });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
        [dispatchNonUndoableWorkoutAction, workout.exercises]
    );

    const onRemoveExerciseNote = useCallback(
        (exerciseIdx: number, noteIdx: number) => {
            dispatchNonUndoableWorkoutAction({
                type: ActionType.RemoveExerciseNote,
                exerciseIdx,
                noteIdx,
            });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setExpandedNotes((prev) => {
                const next = { ...prev };
                delete next[workout.exercises[exerciseIdx].id];
                return next;
            });
        },
        [dispatchNonUndoableWorkoutAction, workout.exercises]
    );

    const onAddExerciseNote = useCallback(
        (exerciseIdx: number) => {
            dispatchNonUndoableWorkoutAction({
                type: ActionType.AddExerciseNote,
                exerciseIdx,
            });
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        [dispatchNonUndoableWorkoutAction]
    );

    const isNotesExpanded = (exercise: Exercise) => {
        const stored = expandedNotes[exercise.id];
        if (stored !== undefined) {
            return stored;
        }
        return exercise.notes.length > 0;
    };

    const onNoteButtonPress = (exercise: Exercise, exerciseIdx: number) => {
        if (exercise.notes.length === 0) {
            onAddExerciseNote(exerciseIdx);
            setExpandedNotes((prev) => ({
                ...prev,
                [exercise.id]: true,
            }));
        } else {
            setExpandedNotes((prev) => ({
                ...prev,
                [exercise.id]: !isNotesExpanded(exercise),
            }));
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        }
    };

    const onRemoveExercise = useCallback(
        (exerciseIdx: number) => {
            const hasFinishedSet =
                workout.exercises[exerciseIdx]?.sets.some(
                    (entry) => entry.finishTime !== undefined
                ) ?? false;
            const shouldSkipWarning = !hasFinishedSet;

            withWarning(
                () => {
                    dispatchNonUndoableWorkoutAction({
                        type: ActionType.RemoveExercise,
                        exerciseIdx,
                    });
                    Haptics.notificationAsync(
                        Haptics.NotificationFeedbackType.Success
                    );
                },
                {
                    title: "Remove Exercise",
                    message: "Are you sure?",
                    enabled: shouldSkipWarning,
                }
            );
        },
        [dispatchNonUndoableWorkoutAction, workout.exercises]
    );

    const onMoveExercise = useCallback(
        (exerciseIdx: number, delta: number) => {
            dispatchNonUndoableWorkoutAction({
                type: ActionType.MoveExercise,
                exerciseIdx,
                delta,
            });
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        [dispatchNonUndoableWorkoutAction]
    );

    const onAdjustRestTimer = useCallback(
        (deltaS: number) => {
            if (!isActiveMode) {
                return;
            }
            adjustRestTimer(deltaS);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        [adjustRestTimer, isActiveMode]
    );

    const calculateSetDuration = (setIdx: number, exerciseIdx: number) => {
        const exercise = workout.exercises[exerciseIdx];
        const set = exercise.sets[setIdx];

        if (set.finishTime === undefined) {
            return null;
        }

        const prevFinishTime =
            findPreviousFinishedSetTime(workout, exerciseIdx, setIdx) ??
            workoutStartTime;

        const totalSeconds = Math.ceil(
            (set.finishTime - prevFinishTime) / 1000
        );

        if (totalSeconds <= 0 || totalSeconds > 600) {
            return "-";
        }

        const nMins = Math.floor(totalSeconds / 60);
        const nSeconds = totalSeconds % 60;

        return `${nMins}m${nSeconds.toString().padStart(2, "0")}s`;
    };

    const getSetProgress = useCallback(
        (exerciseIdx: number, setIdx: number) => {
            const exercise = workout.exercises[exerciseIdx];
            if (!exercise) {
                return 0;
            }

            return getSetProgressForSets(
                previousSetsByExerciseId[exercise.exerciseId],
                exercise.sets,
                setIdx
            );
        },
        [previousSetsByExerciseId, workout.exercises]
    );

    const onShowExerciseHistory = useCallback((exerciseId: string) => {
        setActiveModal(ModalType.ExerciseHistory);
        setHistoryExerciseId(exerciseId);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }, []);

    const onCloseExerciseHistory = useCallback(() => {
        setActiveModal(ModalType.None);
    }, []);

    const onSelectExerciseHistoryWorkout = useCallback(
        async (workoutId: string) => {
            setActiveModal(ModalType.None);

            const isSelectedWorkoutCurrent = workoutId === workout.id;
            if (isSelectedWorkoutCurrent) {
                return;
            }

            const targetWorkout = completedWorkouts.find(
                (completedWorkout) => completedWorkout.id === workoutId
            );
            if (!targetWorkout) {
                console.error(`Unable to locate workout: ${workoutId}`);
                return;
            }

            if (isActiveMode) {
                await persistActiveWorkout();
            }

            setWorkout(targetWorkout);

            if (isActiveMode) {
                minimizeActiveWorkout();
            }

            router.replace("/workout?mode=history");

            await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        [
            completedWorkouts,
            isActiveMode,
            minimizeActiveWorkout,
            persistActiveWorkout,
            router,
            setWorkout,
            workout.id,
        ]
    );

    const onOpenExerciseList = useCallback(() => {
        setActiveModal(ModalType.ExerciseList);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }, []);

    const startDateLabel = useMemo(() => {
        const date = new Date(workout.startTimestamp);
        if (Number.isNaN(date.getTime())) {
            return "Unknown date";
        }

        return date.toLocaleDateString(undefined, {
            month: "short",
            day: "2-digit",
            year: "numeric",
        });
    }, [workout.startTimestamp]);

    const canSaveWorkout =
        !isTemplateMode ||
        (workout.name.trim().length > 0 && workout.exercises.length > 0);

    const canOpenTemplateHistory =
        isActiveMode &&
        typeof workout.metadata?.templateId === "string" &&
        workout.metadata.templateId.trim().length > 0;

    const onOpenTemplateHistory = useCallback(async () => {
        if (!isActiveMode || isOpeningTemplateHistory) {
            return;
        }

        const templateId =
            typeof workout.metadata?.templateId === "string"
                ? workout.metadata.templateId.trim()
                : "";
        if (templateId.length === 0) {
            return;
        }

        setIsOpeningTemplateHistory(true);
        try {
            await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

            await new Promise<void>((resolve) => {
                requestAnimationFrame(() => resolve());
            });

            await persistActiveWorkout();
            minimizeActiveWorkout();

            router.replace({
                pathname: "/(tabs)/history",
                params: { templateId },
            });
        } catch (error) {
            console.error(error);
            setIsOpeningTemplateHistory(false);
        }
    }, [
        isActiveMode,
        isOpeningTemplateHistory,
        minimizeActiveWorkout,
        persistActiveWorkout,
        router,
        workout.metadata?.templateId,
    ]);

    return {
        isLoading,
        workout,
        startDateLabel,
        workoutDurationS,
        hasActiveRestTimer,
        remainingRestTimeS,
        totalRestDurationS,
        exerciseDefs,
        visibleSetMetric,
        historyExerciseId,
        activeModal,
        isHistoryMode,
        isTemplateMode,
        canSaveWorkout,
        canOpenTemplateHistory,
        isOpeningTemplateHistory,
        canUndoWorkoutEdit,
        onChangeWorkoutName,
        setActiveModal,
        isModalActive,
        onChangeWorkoutNotes,
        onChangeExerciseNotes,
        onChangeWeight,
        onChangeRep,
        onChangeEffortValue,
        onCycleSetType,
        onCycleVisibleSetMetric,
        onAdjustWeight,
        onAdjustReps,
        onAdjustEffortValue,
        onFinishSet,
        onRemoveSet,
        onAddSet,
        onCopyToCurrentSet,
        onCopyPreviousSet,
        onRemoveExerciseNote,
        onAddExerciseNote,
        isNotesExpanded,
        onNoteButtonPress,
        onAddExercise: async (exerciseId: string) => {
            await workoutCore.onAddExercise(exerciseId);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        onOpenExerciseList,
        onRemoveExercise,
        onMoveExercise,
        persistActiveWorkout,
        onCreateExerciseDef,
        onUpdateExerciseDef: workoutCore.updateExerciseDef,
        onDeleteExerciseDef: workoutCore.deleteExerciseDef,
        onMergeExerciseDefs: async (
            targetExerciseDefId: string,
            sourceExerciseDefIds: string[]
        ) => {
            await workoutCore.mergeExerciseDefs(
                targetExerciseDefId,
                sourceExerciseDefIds
            );
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        },
        onFinishWorkout,
        onCancelWorkout,
        onAdjustRestTimer,
        calculateSetDuration,
        getSetProgress,
        onShowExerciseHistory,
        onCloseExerciseHistory,
        onSelectExerciseHistoryWorkout,
        onOpenTemplateHistory,
        onStartWorkoutEdit,
        onEndWorkoutEdit,
        onRequestUndoWorkoutEdit,
    };
};
