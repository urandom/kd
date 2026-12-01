package ext

import (
	"context"
	"fmt"
	"log"

	"github.com/dop251/goja"
)

type Manager struct {
	ctx    context.Context
	loader Loader
}

func NewManager(ctx context.Context, loader Loader) Manager {
	return Manager{ctx: ctx, loader: loader}
}

func (m Manager) Start(
	opts ...Option,
) error {
	ext, err := m.loader.Extensions()
	if err != nil {
		return fmt.Errorf("loading extensions: %v", err)
	}

	o := options{}
	o.apply(opts...)

	for name, e := range ext {
		go func(name, e string) {
			rt := &runtime{
				name:    name,
				options: o,
				vm:      goja.New(),
				ops:     make(chan func()),
			}
			rt.SetData(m.ctx)
			log.Println("Running extension", name)
			m.Run(e, rt)
		}(name, e)
	}

	return nil
}

func (m Manager) Run(ext string, rt *runtime) {
	if _, err := rt.vm.RunString(ext); err == nil {
		rt.loop()
	} else {
		log.Printf("Error running %s: %v", rt.name, err)
	}
}
